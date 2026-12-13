import { it, expect, vi } from 'vitest'
import { OutputChannel } from '../../src/main/pty/output-channel'

it('resumes a paused producer and retains a bounded tail with no consumer', () => {
  const send = vi.fn(), resume = vi.fn(), pause = vi.fn()
  const channel = new OutputChannel(send, pause, resume)
  channel.push('x'.repeat(140000))
  channel.keepTail()
  channel.push('y'.repeat(800000) + 'end')
  expect(pause).toHaveBeenCalledOnce()
  expect(resume).toHaveBeenCalledOnce()
  channel.attach('next')
  const output = send.mock.calls[0][1]
  expect(output.length).toBeLessThan(33000)
  expect(output).toContain('truncated')
  expect(output.endsWith('end')).toBe(true)
})
