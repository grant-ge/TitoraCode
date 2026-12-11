import { expect, it, vi } from 'vitest'
import { OutputChannel } from '@main/pty/output-channel'

it('buffers startup output, pauses a fast shell and ignores acknowledgements from a previous view', () => {
  const send = vi.fn(), pause = vi.fn(), resume = vi.fn()
  const channel = new OutputChannel(send, pause, resume)
  const data = '中😀'.repeat(50000)
  channel.push(data)
  expect(send).not.toHaveBeenCalled()
  expect(pause).toHaveBeenCalledOnce()
  channel.attach('first')
  expect(send).toHaveBeenLastCalledWith('first', data)
  channel.detach('first')
  channel.attach('second')
  channel.acknowledge('first', data.length)
  expect(resume).not.toHaveBeenCalled()
  expect(send).toHaveBeenLastCalledWith('second', data)
  channel.acknowledge('second', data.length)
  expect(resume).toHaveBeenCalledOnce()
  channel.push('done')
  channel.flush()
  expect(send).toHaveBeenLastCalledWith('second', 'done')
})
