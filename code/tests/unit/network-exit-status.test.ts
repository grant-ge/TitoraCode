import { afterEach, expect, it, vi } from 'vitest'
import { SingBoxManager } from '../../src/main/proxy/sing-box-manager'

vi.mock('electron', () => ({ app: { getPath: () => '/mock' } }))
vi.mock('fs', async importOriginal => ({
  ...await importOriginal<typeof import('fs')>(),
  mkdirSync: vi.fn(),
}))
vi.mock('os', async importOriginal => ({
  ...await importOriginal<typeof import('os')>(),
  platform: () => 'darwin',
}))
vi.mock('../../src/main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

afterEach(() => vi.unstubAllEnvs())

it('never treats a running macOS tunnel as a measurement of the expected IP', async () => {
  vi.stubEnv('INKESS_ENABLE_MAC_PROBES', '0')
  const manager = new SingBoxManager()
  vi.spyOn(manager, 'reconcileStatus').mockResolvedValue()
  Object.assign(manager, { _status: 'running' })
  const status = vi.fn()
  manager.onStatus(status)
  const expectedIp = '192.0.2.15'
  expect(await manager.testConnectivity(expectedIp)).toEqual({ success: true })
  expect(status).toHaveBeenCalledWith(expect.objectContaining({
    tunRunning: true, expectedIp, actualIp: null, lastTestAt: null, latencyMs: null,
  }))
})

it('leaves foreign tunnels alone and retries failed owned cleanup', async () => {
  const manager = new SingBoxManager()
  const stop = vi.fn().mockRejectedValueOnce(new Error('DNS_RESTORE_FAILED')).mockResolvedValue(undefined)
  const getStatus = vi.fn().mockResolvedValue({ ok: true, owner_pid: 123, singbox_running: true })
  Object.assign(manager, { _helperClient: { stop, getStatus } })
  await manager.reconcileStatus()
  await manager.stop()
  expect(stop).not.toHaveBeenCalled()
  Object.assign(manager, { _helperAuthoritative: true })
  await expect(manager.stop()).rejects.toThrow('DNS_RESTORE_FAILED')
  await Promise.all([manager.stop(), manager.stop()])
  expect(stop).toHaveBeenCalledTimes(2)
})
