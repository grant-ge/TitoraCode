import { afterEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { backgroundGraceMs, terminalViewport } from '../../src/renderer/views/terminal/viewport'

const terminals: Terminal[] = []
afterEach(() => {
  terminals.splice(0).forEach(term => term.dispose())
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function create() {
  const term = new Terminal({ cols: 80, rows: 24, allowProposedApi: true })
  terminals.push(term)
  const open = vi.spyOn(term, 'open').mockImplementation(() => {})
  const resize = vi.fn()
  const disconnect = vi.fn()
  const observe = vi.fn()
  let tick!: () => void
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { tick = cb }
    observe = observe
    disconnect = disconnect
  })
  const container = { offsetWidth: 0, offsetHeight: 0 }
  const view = terminalViewport(term, container as HTMLElement, resize)
  const write = async (data: string) => {
    view.beforeWrite(data)
    await new Promise<void>(done => term.write(data, done))
  }
  return { term, view, write, open, observe, container, resize, disconnect, tick: () => tick() }
}

describe('terminal viewport', () => {
  it('keeps the live parser and both buffers through first display', async () => {
    const { term, view, open, observe, write } = create()
    await write('日志🌱\r\n\x1b[?1049h\x1b[31mALT\x1b[0m')
    expect(term.buffer.active.type).toBe('alternate')
    expect(open).not.toHaveBeenCalled()
    expect(view.search).toBeUndefined()
    view.open()
    view.open()
    expect(open).toHaveBeenCalledOnce()
    expect(observe).toHaveBeenCalledOnce()
    expect(view.search).toBeDefined()
    expect(term.buffer.active.getLine(1)?.translateToString(true)).toBe('ALT')
    await write('\x1b[?1049l')
    expect(term.buffer.active.getLine(0)?.translateToString(true)).toBe('日志🌱')
  })

  it.each(['\x1b]10;?\x07', '\x9d11;?\x07', 'tail\x1b', '\x1bP'])(
    'attaches before a possible display-dependent sequence %j', data => {
      const { view, open } = create()
      view.beforeWrite(data)
      expect(open).toHaveBeenCalledOnce()
      view.beforeWrite(']11;?\x07')
      expect(open).toHaveBeenCalledOnce()
    })

  it('ignores zero size and late resizes, and disposes the observer once', () => {
    const { view, resize, disconnect, container, tick } = create()
    view.open()
    expect(resize).not.toHaveBeenCalled()
    Object.assign(container, { offsetWidth: 640, offsetHeight: 400 })
    tick()
    tick()
    expect(resize.mock.calls).toEqual([[80, 24]])
    view.dispose()
    container.offsetWidth++
    tick()
    expect(resize).toHaveBeenCalledOnce()
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('releases search and layout while retaining the parser and its original DOM root', () => {
    vi.useFakeTimers()
    const { term, view, container, observe, open, disconnect, resize, tick } = create()
    const load = vi.spyOn(term, 'loadAddon')
    view.open()
    expect(load).toHaveBeenCalledOnce()
    const search = view.search!
    const release = vi.spyOn(search, 'dispose')
    view.suspend()
    view.suspend()
    expect(vi.getTimerCount()).toBe(1)
    expect(release).toHaveBeenCalledOnce()
    expect(view.search).toBeUndefined()
    expect(disconnect).toHaveBeenCalledOnce()
    Object.assign(container, { offsetWidth: 700, offsetHeight: 480 })
    tick()
    expect(resize).not.toHaveBeenCalled()
    view.open()
    expect(vi.getTimerCount()).toBe(0)
    expect(observe).toHaveBeenCalledTimes(2)
    expect(open).toHaveBeenCalledOnce()
    expect(resize).toHaveBeenCalledOnce()
    expect(view.search).not.toBe(search)
    view.suspend()
    view.dispose()
    expect(vi.getTimerCount()).toBe(0)
    expect(view.search).toBeUndefined()
  })

  it.each(['visible', 'renderer', 'row', 'cell', 'decorated', 'reader', 'sync', 'supported'])(
    'only removes known, hidden DOM cells after the grace period (%s)', scenario => {
      vi.useFakeTimers()
      const { term, view } = create()
      view.open()
      const clear = vi.fn()
      const rows = Array.from({ length: term.rows }, () => ({
        nodeName: 'DIV', childNodes: [{ nodeName: 'SPAN', childElementCount: 0 }], replaceChildren: clear,
      }))
      if (scenario === 'row') rows.at(-1)!.nodeName = 'SECTION'
      if (scenario === 'cell') rows.at(-1)!.childNodes[0].nodeName = 'CANVAS'
      if (scenario === 'decorated') rows.at(-1)!.childNodes[0].childElementCount = 1
      if (scenario === 'reader') term.options.screenReaderMode = true
      if (scenario === 'sync') vi.spyOn(term, 'modes', 'get').mockReturnValue({ ...term.modes, synchronizedOutputMode: true })
      const refresh = vi.spyOn(term, 'refresh').mockImplementation(() => {})
      const root = {
        getClientRects: () => scenario === 'visible' ? [{}] : [],
        querySelector: () => scenario === 'renderer' ? null : { children: rows, childNodes: rows },
      }
      const element = vi.spyOn(term, 'element', 'get').mockReturnValue(root as unknown as HTMLElement)
      view.suspend()
      vi.advanceTimersByTime(backgroundGraceMs - 1)
      expect(clear).not.toHaveBeenCalled()
      vi.advanceTimersByTime(1)
      expect(clear).toHaveBeenCalledTimes(scenario === 'supported' ? term.rows : 0)
      expect(refresh).not.toHaveBeenCalled()
      element.mockRestore()
      view.open()
      view.open()
      expect(refresh.mock.calls).toEqual(scenario === 'supported' ? [[0, term.rows - 1]] : [])
    })

  it('disposes a never-selected parser without ever creating a renderer', () => {
    const { term, view, open, disconnect } = create()
    const dispose = vi.spyOn(term, 'dispose')
    view.dispose()
    view.open()
    view.beforeWrite('\x1b]')
    expect(open).not.toHaveBeenCalled()
    expect(disconnect).not.toHaveBeenCalled()
    expect(dispose).toHaveBeenCalledOnce()
  })
})
