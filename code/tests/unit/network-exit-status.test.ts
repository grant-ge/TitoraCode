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
vi.mock('../../src/main/logger', () => ({ default: { info: vi.fn() } }))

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
