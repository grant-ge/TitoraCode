import { it, expect, vi, afterEach } from 'vitest'
import { NetworkHealth } from '../../src/main/proxy/network-health'

afterEach(() => { vi.useRealTimers() })
it('preserves the recovery budget across a reconnect and cancels stale probes', async () => {
  vi.useFakeTimers()
  const probe = vi.fn(async () => ({ success: false }))
  const reconnect = vi.fn(async () => { health.configure(false); health.configure(true) })
  const health: NetworkHealth = new NetworkHealth({ probe, running: async () => true, reconnect, publish: vi.fn() })
  health.configure(true)
  await vi.advanceTimersByTimeAsync(75000)
  expect(health.alert).toBe('unstable')
  await vi.advanceTimersByTimeAsync(180000)
  expect(reconnect).toHaveBeenCalledOnce()
  expect(health.alert).toBe('failed')
  health.configure(false)
  expect(vi.getTimerCount()).toBe(0)
})

it('ignores a probe from a previous route', async () => {
  const reconnect = vi.fn()
  let resolve!: (v: { success: boolean, actualIp: string }) => void
  const health = new NetworkHealth({ probe: () => new Promise(r => { resolve = r }),
    running: async () => true, reconnect, publish: vi.fn() })
  health.configure(true, 'old')
  const task = health.check()
  health.configure(false)
  health.configure(true, 'new')
  resolve({ success: false, actualIp: 'foreign' })
  await task
  expect(reconnect).not.toHaveBeenCalled()
  health.configure(false)
})
