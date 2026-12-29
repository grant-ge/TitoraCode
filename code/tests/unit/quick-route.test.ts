import { afterEach, expect, it, vi } from 'vitest'
import type { NetworkEnvironment } from '../../src/shared/network'
import { applyRoute } from '../../src/renderer/views/network/quickRoute'

vi.mock('../../src/renderer/i18n', () => ({ getT: () => (key: string) => key }))

function state(version: number, system: boolean): NetworkEnvironment {
  return {
    version, enabled: true, error: '', regional: { source: 'system' }, phase: 'on',
    appProxy: { key: 'test', latencyMs: 1234, actualIp: '192.0.2.1', tunnel: { phase: system ? 'on' : 'off', system, error: '' } },
  }
}

function mockHost() {
  const select = vi.fn().mockResolvedValue({ success: true })
  const read = vi.fn()
  const deviceRoute = vi.fn().mockResolvedValue({ success: true })
  vi.stubGlobal('window', { api: { network: { state: read }, nodes: { select }, deviceRoute } })
  return { select, read, deviceRoute }
}

afterEach(() => { vi.unstubAllGlobals() })

it('starts TUN from application mode without editing the current node or policy', async () => {
  const { select, read, deviceRoute } = mockHost()
  const active = state(2, false)
  active.choice = { id: 'catalog', nodes: 'Tokyo' }
  active.appProxy!.mode = 'rules'
  read.mockResolvedValueOnce(active)
  await applyRoute(active, { scope: 'tun' })
  expect(select).not.toHaveBeenCalled()
  expect(deviceRoute.mock.calls).toEqual([[true, false, undefined]])
})

it('verifies a combined selection before switching from the desktop proxy to TUN', async () => {
  const { select, read, deviceRoute } = mockHost()
  read.mockResolvedValueOnce(state(3, true)).mockResolvedValueOnce(state(3, false))
  const choice = { id: 'catalog', nodes: 'Tokyo' }
  await applyRoute(state(2, true), { scope: 'tun', choice, mode: 'global' })
  expect(select).toHaveBeenCalledWith(choice, { version: 2, mode: 'global' })
  expect(deviceRoute.mock.calls).toEqual([[false, true], [true, false, undefined]])
})

it('preserves the device route when the candidate fails', async () => {
  const { select, deviceRoute } = mockHost()
  select.mockResolvedValueOnce({ success: false, error: 'unavailable' })
  await expect(applyRoute(state(2, true), { scope: 'tun', mode: 'global' })).rejects.toThrow('unavailable')
  expect(deviceRoute).not.toHaveBeenCalled()
})

it('does not start a tunnel after a concurrent route change during release', async () => {
  const { read, deviceRoute } = mockHost()
  read.mockResolvedValueOnce(state(2, true)).mockResolvedValueOnce(state(3, false))
  await expect(applyRoute(state(2, true), { scope: 'tun' })).rejects.toThrow('profiles.stale')
  expect(deviceRoute.mock.calls).toEqual([[false, true]])
})

it('requires new consent if a stale GNOME proxy port changed', async () => {
  const { read, deviceRoute } = mockHost()
  const initial = state(2, false)
  const next = state(2, false)
  initial.appProxy!.tunnel = { phase: 'error', system: true, stalePort: 12001, error: 'stale' }
  next.appProxy!.tunnel = { phase: 'error', system: true, stalePort: 12002, error: 'stale' }
  read.mockResolvedValueOnce(next)
  await expect(applyRoute(initial, { scope: 'system' })).rejects.toThrow('profiles.stale')
  expect(deviceRoute).not.toHaveBeenCalled()
})
