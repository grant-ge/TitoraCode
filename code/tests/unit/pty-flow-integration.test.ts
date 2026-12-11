import { expect, it } from 'vitest'
import { spawn } from 'node-pty'
import { Terminal } from '@xterm/xterm'
import { OutputChannel } from '@main/pty/output-channel'

it.skipIf(process.platform === 'win32')('delivers ordered UTF-8 output through a real PTY to a slow xterm consumer', async () => {
  const terminal = new Terminal({ cols: 80, rows: 10 })
  const rows = 40000
  const child = spawn(process.execPath, ['-e',
    `process.stdout.write(Array.from({length:${rows}}, (_, i) => '中文' + i).join('\\n') + '\\nEND\\n')`,
  ], { cols: 80, rows: 10 })
  const received: string[] = []
  let pauses = 0
  let pending = 0
  let drained!: () => void
  const consumed = new Promise<void>(resolve => { drained = resolve })
  let exited = false
  const channel = new OutputChannel((_token, data) => {
    pending++
    received.push(data)
    terminal.write(data, () => {
      channel.acknowledge('view', data.length)
      if (--pending === 0 && exited) drained()
    })
  }, () => {
    pauses++
    child.pause()
    if (pauses === 1) setImmediate(() => channel.attach('view'))
  }, () => child.resume())
  try {
    child.onData(data => channel.push(data))
    const ended = new Promise<number>(resolve => child.onExit(event => {
      channel.flush()
      exited = true
      if (!pending) drained()
      resolve(event.exitCode)
    }))
    expect(await ended).toBe(0)
    await consumed
    const expected = Array.from({ length: rows }, (_, i) => '中文' + i)
    expect(received.join('').replace(/\r/g, '').trimEnd().split('\n')).toEqual([...expected, 'END'])
    expect(pauses).toBeGreaterThan(0)
  } finally {
    channel.detach()
    terminal.dispose()
    try { child.kill() } catch { /* exited */ }
  }
}, 20000)
