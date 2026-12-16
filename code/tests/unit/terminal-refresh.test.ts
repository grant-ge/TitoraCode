import { describe, expect, it, vi } from 'vitest'
import type { Terminal } from '@xterm/xterm'
import { filterTerminalSelection } from '../../src/renderer/views/terminal/refresh'

function fixture(selected = false) {
  const select = vi.fn()
  class Service {
    handleSelectionChanged(start: number[] | undefined, end: number[] | undefined, column: boolean) {
      select(start, end, column)
    }
  }
  const service = new Service()
  const term = {
    _core: { _renderService: service },
    element: { querySelector: (): object | null => ({}) },
    buffer: { active: { type: 'normal', baseY: 80, viewportY: 80 } },
    hasSelection: () => selected,
    options: { screenReaderMode: false },
    modes: { synchronizedOutputMode: false },
  }
  const active = vi.fn(() => true)
  const install = () => filterTerminalSelection(term as unknown as Terminal, active)
  const clear = () => service.handleSelectionChanged(undefined, undefined, false)
  return { term, service, install, active, clear, select }
}

describe('xterm DOM selection updates', () => {
  it('skips only duplicate clears at the live tail, preserving selections and column mode', () => {
    const { service, install, clear, select } = fixture()
    const filter = install()!
    clear()
    clear()
    filter.reveal()
    expect(select).not.toHaveBeenCalled()
    service.handleSelectionChanged([1, 1], [5, 1], false)
    service.handleSelectionChanged([1, 1], [5, 1], false)
    clear()
    clear()
    service.handleSelectionChanged(undefined, undefined, true)
    clear()
    expect(select.mock.calls).toEqual([
      [[1, 1], [5, 1], false], [[1, 1], [5, 1], false],
      [undefined, undefined, false], [undefined, undefined, true], [undefined, undefined, false],
    ])
  })

  it('forwards the first clear of a pre-existing selection', () => {
    const { install, clear, select } = fixture(true)
    install()
    clear()
    clear()
    expect(select).toHaveBeenCalledOnce()
  })

  it('coalesces a hidden burst into a single update on reveal', () => {
    const { install, active, clear, select } = fixture()
    const filter = install()!
    active.mockReturnValue(false)
    for (let n = 0; n < 1000; n++) clear()
    expect(select).not.toHaveBeenCalled()
    active.mockReturnValue(true)
    filter.reveal()
    filter.reveal()
    clear()
    expect(select.mock.calls).toEqual([[undefined, undefined, false]])
  })

  it('a real selection supersedes the deferred clear', () => {
    const { service, install, active, clear, select } = fixture()
    const filter = install()!
    active.mockReturnValue(false)
    clear()
    service.handleSelectionChanged([3, 6], [4, 6], false)
    active.mockReturnValue(true)
    filter.reveal()
    expect(select.mock.calls).toEqual([[[3, 6], [4, 6], false]])
  })

  it.each(['scrolled', 'alternate', 'reader', 'sync', 'selected', 'disposed', 'replaced'])(
    'discards a deferred redraw if state changed before reveal (%s)', reason => {
      const { term, service, install, active, clear, select } = fixture()
      const filter = install()!
      active.mockReturnValue(false)
      clear()
      if (reason === 'scrolled') term.buffer.active.viewportY--
      if (reason === 'alternate') term.buffer.active.type = 'alternate'
      if (reason === 'reader') term.options.screenReaderMode = true
      if (reason === 'sync') term.modes.synchronizedOutputMode = true
      if (reason === 'selected') term.hasSelection = () => true
      if (reason === 'disposed') filter.dispose()
      if (reason === 'replaced') service.handleSelectionChanged = vi.fn()
      active.mockReturnValue(true)
      filter.reveal()
      expect(select).not.toHaveBeenCalled()
      if (['scrolled', 'alternate', 'reader'].includes(reason)) {
        clear()
        expect(select).toHaveBeenCalledOnce()
      }
    })

  it('falls back on an incompatible renderer or a pre-existing override', () => {
    expect(filterTerminalSelection({} as Terminal, () => true)).toBeUndefined()
    const frozen = fixture()
    Object.freeze(frozen.service)
    expect(frozen.install()).toBeUndefined()
    const changed = fixture()
    Object.setPrototypeOf(changed.service, { handleSelectionChanged() {} })
    expect(changed.install()).toBeUndefined()
    const unknown = fixture()
    unknown.term.element.querySelector = () => null
    expect(unknown.install()).toBeUndefined()
    const { service, install, select } = fixture()
    const filter = install()!
    expect(install()).toBeUndefined()
    const original = service.handleSelectionChanged
    const other = vi.fn(original)
    service.handleSelectionChanged = other
    filter.dispose()
    expect(service.handleSelectionChanged).toBe(other)
    other(undefined, undefined, false)
    expect(select).toHaveBeenCalledOnce()
  })

  it('restores only the owned method, with no timer or parser hooks', () => {
    const { term, service, install } = fixture()
    const original = service.handleSelectionChanged
    const filter = install()!
    expect(Object.keys(term._core)).toEqual(['_renderService'])
    expect(Object.hasOwn(term._core, 'refresh')).toBe(false)
    expect(service.handleSelectionChanged).not.toBe(original)
    filter.dispose()
    filter.dispose()
    expect(service.handleSelectionChanged).toBe(original)
  })
})
