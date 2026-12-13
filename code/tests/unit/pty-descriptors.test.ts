import { expect, it } from 'vitest'
import { readdirSync } from 'node:fs'
import { spawn } from 'node-pty'

it.skipIf(process.platform !== 'darwin')('releases macOS PTY and exit monitor descriptors', async () => {
  const count = () => readdirSync('/dev/fd').length
  const run = () => new Promise<void>(resolve => {
    const proc = spawn('/usr/bin/true', [])
    proc.onExit(() => resolve())
  })
  await run()
  const before = count()
  for (let i = 0; i < 32; i++) await run()
  expect(count()).toBeLessThanOrEqual(before + 4)
})
