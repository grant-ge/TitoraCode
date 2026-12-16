import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Terminal } from '@xterm/xterm'
import { terminalOutput } from '../../src/renderer/views/terminal/output'

const terminals: Terminal[] = []
const log = Array.from({ length: 5400 }, (_, i) => '日志🌱 ' + i + '\r\n').join('')

function create() {
  const term = new Terminal({ cols: 22, rows: 8, scrollback: 150, allowProposedApi: true })
  terminals.push(term)
  return term
}

function snapshot(term: Terminal) {
  const b = term.buffer.active
  const lines = Array.from({ length: b.length }, (_, i) => {
    const line = b.getLine(i)!
    return [line.isWrapped, line.translateToString(false)]
  })
  return [b.type, b.baseY, b.viewportY, b.cursorX, b.cursorY, lines]
}

async function render(term: Terminal, frames: string[], active = false) {
  const writes = vi.spyOn(term, 'write')
  const expected = frames.reduce((n, item) => n + item.length, 0)
  let acknowledged = 0
  await new Promise<void>(resolve => {
    const sink = terminalOutput(term, () => active, count => {
      acknowledged += count
      if (acknowledged >= expected) resolve()
    })
    for (const frame of frames) sink.push(frame)
  })
  expect(acknowledged).toBe(expected)
  return writes.mock.calls.map(call => call[0] as string)
}

beforeEach(() => vi.stubGlobal('document', { hidden: false }))
afterEach(() => {
  terminals.splice(0).forEach(term => term.dispose())
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('terminal output', () => {
  it('produces the same cells, scrollback, wrapping and cursor as full parsing', async () => {
    const expected = create()
    const actual = create()
    const frames = ['start'.repeat(40), log, 'end ' + '🙂'.repeat(34) + '\r\n$ ']
    await new Promise<void>(resolve => expected.write(frames.join(''), resolve))
    const writes = await render(actual, frames)
    expect(writes.join('')).toBe(frames.join(''))
    expect(writes.every(chunk => chunk.length <= 24576)).toBe(true)
    expect(snapshot(actual)).toEqual(snapshot(expected))
  })

  it.each(['\x1b[31m', '\x1b[?1049h', '\x1b]0;title', '\x9b1m', '\x07'])(
    'preserves control sequences and the following stream %j', async prefix => {
      const frames = [prefix, log, '\x1b[0m\x1b[?1049l']
      expect((await render(create(), frames)).join('')).toBe(frames.join(''))
    })

  it('batches background ACKs until the deadline or activation, without acknowledging pending writes', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'queueMicrotask'] })
    const writes = vi.fn()
    const consumed = vi.fn()
    const output = terminalOutput({ write: writes }, () => false, consumed)
    output.push('🌱')
    output.push('中文')
    output.flush()
    expect(consumed).not.toHaveBeenCalled()
    writes.mock.calls[0][1]()
    vi.advanceTimersByTime(0)
    expect(writes.mock.calls[1][0]).toBe('中文')
    vi.advanceTimersByTime(2)
    writes.mock.calls[1][1]()
    expect(consumed).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2)
    expect(consumed.mock.calls).toEqual([[4]])
    output.push('activate')
    writes.mock.calls[2][1]()
    output.flush()
    expect(consumed.mock.calls).toEqual([[4], [8]])
    output.push('stale')
    writes.mock.calls[3][1]()
    output.dispose()
    vi.runAllTimers()
    expect(consumed).toHaveBeenCalledTimes(2)
  })

  it.each([
    [true, false, 1],
    [false, true, 1],
    [false, false, 24576],
  ] as const)('acknowledges immediately for active=%s hidden=%s units=%s',
    (active, hidden, units) => {
      vi.useFakeTimers()
      vi.stubGlobal('document', { hidden })
      const consumed = vi.fn()
      const output = terminalOutput({ write: (_, done) => done?.() }, () => active, consumed)
      output.push('a'.repeat(units))
      expect(consumed.mock.calls).toEqual([[units]])
      expect(vi.getTimerCount()).toBe(0)
    })

  it('flushes only parsed slices on input and ignores disposal mid-frame', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'queueMicrotask'] })
    const write = vi.fn()
    const consumed = vi.fn()
    const output = terminalOutput({ write }, () => true, consumed)
    output.push('a'.repeat(70000))
    write.mock.calls[0][1]()
    vi.advanceTimersByTime(0)
    expect(consumed).not.toHaveBeenCalled()
    output.flush()
    expect(consumed.mock.calls).toEqual([[32768]])
    output.dispose()
    write.mock.calls[1][1]()
    vi.runAllTimers()
    expect(write).toHaveBeenCalledTimes(2)
    expect(consumed.mock.calls).toEqual([[32768]])
  })

  it('drains remaining output when the window becomes hidden between slices', () => {
    vi.useFakeTimers({ toFake: ['queueMicrotask'] })
    const write = vi.fn()
    const consumed = vi.fn()
    const output = terminalOutput({ write }, () => false, consumed)
    const data = 'a'.repeat(24575) + '🌱' + 'b'.repeat(70000)
    output.push(data)
    write.mock.calls[0][1]()
    vi.stubGlobal('document', { hidden: true })
    vi.runAllTicks()
    expect(write.mock.calls[1][0]).toBe(data.slice(24575))
    write.mock.calls[1][1]()
    expect(consumed.mock.calls).toEqual([[data.length]])
  })

  it.each([true, false])('acknowledges a multi-slice Tauri frame once, active=%s', active => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'queueMicrotask'] })
    const write = vi.fn()
    const consumed = vi.fn()
    const output = terminalOutput({ write }, () => active, consumed)
    const data = '🌱'.repeat(33000)
    output.push(data)
    for (let i = 0; i < 3; i++) {
      expect(consumed).not.toHaveBeenCalled()
      write.mock.calls[i][1]()
      vi.advanceTimersByTime(0)
    }
    expect(write.mock.calls.map(([s]) => s).join('')).toBe(data)
    expect(consumed.mock.calls).toEqual([[data.length]])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('preserves foreground output and does not split surrogate pairs', async () => {
    const data = 'a'.repeat(32767) + '🌱' + log
    const writes = await render(create(), [data], true)
    expect(writes[0]).toHaveLength(32767)
    expect(writes.join('')).toBe(data)
  })

  it('keeps full output with a selection, a scrolled viewport or a very long line', async () => {
    const selected = create()
    vi.spyOn(selected, 'hasSelection').mockReturnValue(true)
    expect((await render(selected, [log])).join('')).toBe(log)
    const scrolled = create()
    await new Promise<void>(resolve => scrolled.write(log, resolve))
    scrolled.scrollLines(-10)
    expect(scrolled.buffer.active.viewportY).toBeLessThan(scrolled.buffer.active.baseY)
    expect((await render(scrolled, [log])).join('')).toBe(log)
    const long = log + 'x'.repeat(25000)
    expect((await render(create(), [long])).join('')).toBe(long)
  })

  it('ignores late parser callbacks and cancels work on disposal', () => {
    const term = create()
    const writes = vi.spyOn(term, 'write').mockImplementation(() => {})
    const consumed = vi.fn()
    const output = terminalOutput(term, () => false, consumed)
    output.push('hello')
    output.push(log)
    output.dispose()
    writes.mock.calls[0][1]?.()
    output.push('stale')
    expect(writes).toHaveBeenCalledTimes(1)
    expect(consumed).not.toHaveBeenCalled()
  })
})
