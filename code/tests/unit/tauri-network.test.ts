import { afterEach, expect, it, vi } from 'vitest'
import { listen } from '@tauri-apps/api/event'
import { invoke } from '@tauri-apps/api/core'
import { deviceTunnel, networkBridge } from '../../src/renderer/tauri/network'
import { formatRate } from '../../src/renderer/views/network/TrafficRate'
import { systemEnvironment } from '../../src/shared/network'

vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn() }))
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }))
vi.mock('../../src/renderer/i18n', () => ({ getT: () => (key: string) => key }))

const { network, nodes } = networkBridge
afterEach(() => vi.resetAllMocks())

it('reads rates only for the requested workspace version and distinguishes idle from unavailable', async () => {
  vi.mocked(invoke).mockResolvedValueOnce({ up: 0, down: 3100 }).mockResolvedValueOnce(null)
  expect(await network.traffic(42)).toEqual({ up: 0, down: 3100 })
  expect(invoke).toHaveBeenCalledWith('network_traffic', { version: 42 })
  expect(await network.traffic(41)).toBeNull()
  expect([undefined, -1, NaN, 0, 999, 1000, 126000, 3400000, 1000000000].map(formatRate))
    .toEqual(['—', '—', '—', '0 B/s', '999 B/s', '1.0 KB/s', '126 KB/s', '3.4 MB/s', '1.0 GB/s'])
})

it('keeps macOS TUN activation failures separate from exit verification', async () => {
  for (const [error, key] of [
    ['service_version', 'nodes.serviceVersion'], ['service_pending', 'policy.approval'],
    ['service_unregistered', 'nodes.enableService'], ['service_repair', 'policy.repair'],
    ['tunnel_proxy', 'nodes.deviceProxy'],
    ['tunnel_prepare', 'nodes.devicePrepare'],
    ['tunnel_launch', 'nodes.deviceLaunch'],
    ['tunnel_routes', 'nodes.deviceRoutes'],
    ['tunnel_dns_setup', 'nodes.deviceDns'],
    ['tunnel_files', 'nodes.deviceFiles'],
    ['tun_dns', 'linux.dns'], ['tun_timeout', 'linux.timeout'], ['tunnel_cleanup', 'nodes.deviceCleanup'],
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce({ ...systemEnvironment, appProxy: { tunnel: { phase: 'error', error } } })
    expect((await network.state()).appProxy?.tunnel?.error).toBe(key)
  }
})

it('requires a valid legacy port for a confirmed GNOME takeover and never passes it to TUN', async () => {
  vi.stubGlobal('window', { api: { platform: 'linux' } })
  try {
    for (const [error, port] of [['desktop_stale:43123', 43123], ['desktop_stale:70000', undefined],
      ['desktop_stale:80', undefined], ['desktop_conflict', undefined]] as const) {
      vi.mocked(invoke).mockResolvedValueOnce({ ...systemEnvironment, appProxy: { tunnel: { phase: 'error', system: true, error } } })
      const tunnel = (await network.state()).appProxy?.tunnel
      expect(tunnel?.stalePort).toBe(port)
      if (port) expect(tunnel?.error).toBe('linux.stale')
    }
    await deviceTunnel(true, true, 43123)
    expect(invoke).toHaveBeenLastCalledWith('network_tunnel', { enabled: true, system: true, recoverPort: 43123 })
    await deviceTunnel(true, false, 43123)
    expect(invoke).toHaveBeenLastCalledWith('network_tunnel', { enabled: true, system: false })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('points Linux users to the desktop keyring and app proxy', async () => {
  vi.stubGlobal('window', { api: { platform: 'linux' } })
  try {
    vi.mocked(invoke).mockRejectedValueOnce('keychain_unavailable').mockRejectedValueOnce('network_unavailable')
    await expect(network.profile()).rejects.toThrow('linux.keyring')
    await expect(nodes.resume()).resolves.toEqual({ success: false, error: 'linux.unavailable' })
  } finally {
    vi.unstubAllGlobals()
  }
})

it('cancels only the matching preview job and keeps connection cancellation separate', async () => {
  vi.mocked(invoke).mockResolvedValue(undefined)
  await nodes.cancel('preview')
  await network.cancel()
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['network_cancel', { job: 'preview' }],
    ['network_cancel', {}],
  ])
})

it('drops late events and releases a pending native registration once', async () => {
  let complete!: (dispose: () => void) => void
  vi.mocked(listen).mockReturnValue(new Promise(resolve => { complete = resolve }))
  const changed = vi.fn()
  const off = network.onChange(changed)
  const [name, deliver] = vi.mocked(listen).mock.calls[0]
  expect(name).toBe('network-changed')
  const event = { event: name, id: 1, payload: systemEnvironment }
  deliver(event)
  expect(changed).toHaveBeenCalledOnce()
  off()
  off()
  deliver(event)
  const dispose = vi.fn()
  complete(dispose)
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  expect(changed).toHaveBeenCalledOnce()
})

it('reports node selection failures without exposing unrecognized native errors', async () => {
  vi.mocked(invoke).mockRejectedValueOnce('missing_node').mockRejectedValueOnce('private provider details')
  const choice = { id: 'catalog', nodes: 'A' }
  expect(await nodes.select(choice)).toEqual({ success: false, error: 'nodes.missing' })
  expect(invoke).toHaveBeenCalledWith('network_action', { action: 'select', choice })
  expect(await nodes.resume()).toEqual({ success: false, error: 'network.error' })
})

it('switches and removes by revision without sending provider credentials', async () => {
  const key = { id: 'work', revision: 'v1' }
  vi.mocked(invoke).mockResolvedValueOnce(key).mockRejectedValueOnce('stale_profile')
  expect(await network.switchProfile(key)).toEqual({ success: true, key })
  expect(await network.remove(key)).toEqual({ success: false, error: 'profiles.stale' })
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['network_action', { action: 'switch', key }],
    ['network_action', { action: 'remove', key }],
  ])
})

it('redacts unknown errors from the profile list and editor', async () => {
  vi.mocked(invoke).mockRejectedValue('https://private.example/?token=secret')
  await expect(network.profiles()).rejects.toThrow('network.error')
  await expect(network.profile('work')).rejects.toThrow('network.error')
})

it('binds access changes and credential requests to the viewed revision', async () => {
  const policy = { fixed: true, port: 7897, mode: 'rules' as const, rules: '', extras: false }
  vi.mocked(invoke).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined).mockResolvedValueOnce(undefined)
  await network.policy(policy, 'revision', true)
  await network.share('192.168.2.3', 15)
  await expect(network.copy('lanKey', 15)).resolves.toBeUndefined()
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['network_policy', { policy, revision: 'revision', rotate: true }],
    ['network_share', { address: '192.168.2.3', version: 15 }],
    ['network_copy', { kind: 'lanKey', version: 15 }],
  ])
  vi.mocked(invoke).mockRejectedValueOnce('invalid_rule:3')
  await expect(network.policy(policy, 'revision')).rejects.toThrow('policy.badRule')
})

it('keeps service approval separate from routing and reports conflicts without retrying', async () => {
  vi.mocked(invoke).mockResolvedValueOnce('pending').mockRejectedValueOnce('tunnel_conflict')
  expect(await network.service('register')).toBe('pending')
  expect(await deviceTunnel(true, true)).toEqual({ success: false, error: 'nodes.deviceConflict' })
  expect(vi.mocked(invoke).mock.calls).toEqual([
    ['network_service', { action: 'register' }],
    ['network_tunnel', { enabled: true, system: true }],
  ])
})

it('distinguishes a failed TUN exit check from a desktop proxy error', async () => {
  for (const [code, label] of [['tun_dns', 'dns'], ['tun_timeout', 'timeout'], ['tun_tls', 'tls'],
    ['tun_uplink', 'uplink'], ['tun_http', 'http'], ['tun_connect', 'connect'], ['desktop_failed', 'desktopFailed']]) {
    vi.mocked(invoke).mockRejectedValueOnce(code)
    await expect(deviceTunnel(true, code === 'desktop_failed')).resolves.toEqual({ success: false, error: 'linux.' + label })
  }
})
