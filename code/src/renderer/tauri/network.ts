import { Channel, invoke } from '@tauri-apps/api/core'
import { onEvent } from './events'
import type { ServiceAction, ServiceStatus, NetworkAccess, NetworkPolicy, NetworkRate, NetworkEnvironment, NetworkProfile, NodeChoice, NodeCatalog, NodeGroup, NodeDelay, ProfileKey, ProfileList } from '../../shared/network'
import { getT, type TranslationKey } from '../i18n'

const errors: Record<string, TranslationKey> = {
  desktop_failed: 'linux.desktopFailed', tun_uplink: 'linux.uplink', tun_dns: 'linux.dns',
  tun_connect: 'linux.connect', tun_timeout: 'linux.timeout', tun_tls: 'linux.tls',
  tun_http: 'linux.http', tun_probe: 'linux.probe',
  invalid_name: 'profiles.invalid', duplicate_name: 'profiles.duplicate', stale_profile: 'profiles.stale',
  active_profile: 'profiles.active', profile_limit: 'profiles.limit', library_full: 'profiles.full',
  storage_error: 'nodes.storage', invalid_snapshot: 'nodes.storage', keychain_unavailable: 'nodes.keychain',
  exit_mismatch: 'nodes.mismatch', verification_failed: 'nodes.unverified', invalid_ip: 'nodes.ipv4',
  rollback_failed: 'nodes.rollback', core_failed: 'nodes.failed', core_missing: 'nodes.failed', core_invalid: 'nodes.failed',
  browser_unavailable: 'browser.unavailable',
  network_busy: 'nodes.busy', refresh_subscription: 'nodes.invalid', missing_node: 'nodes.missing',
  tunnel_unavailable: 'nodes.deviceMissing', tunnel_failed: 'nodes.deviceFailure', tunnel_cleanup: 'nodes.deviceCleanup',
  service_pending: 'policy.approval', service_unregistered: 'nodes.enableService',
  service_version: 'nodes.serviceVersion', service_legacy: 'policy.conflict', service_repair: 'policy.repair',
  tunnel_proxy: 'nodes.deviceProxy',
  tunnel_prepare: 'nodes.devicePrepare',
  tunnel_launch: 'nodes.deviceLaunch',
  tunnel_routes: 'nodes.deviceRoutes',
  tunnel_dns_setup: 'nodes.deviceDns',
  tunnel_files: 'nodes.deviceFiles',
  tunnel_conflict: 'nodes.deviceConflict', tunnel_lost: 'nodes.deviceLost', network_unavailable: 'nodes.deviceLost',
  invalid_port: 'policy.badPort', port_unavailable: 'policy.occupied', rule_limit: 'policy.limit', lan_invalid: 'policy.badLan',
  invalid_address: 'nodes.hint', cancelled: 'nodes.cancelled',
}
function stalePort(code: unknown) {
  const port = Number(/^desktop_stale:(\d{4,5})$/.exec(String(code))?.[1])
  return port >= 1024 && port <= 65535 ? port : undefined
}
function message(code: unknown) {
  if (typeof window !== 'undefined' && window.api?.platform === 'win32') {
    if (code === 'desktop_conflict' || code === 'tunnel_conflict') return getT()('windows.conflict')
    if (code === 'desktop_failed' || code === 'tunnel_failed' || code === 'tunnel_unavailable') return getT()('windows.failed')
    if (code === 'keychain_unavailable') return getT()('windows.vault')
  }
  if (typeof window !== 'undefined' && window.api?.platform === 'linux') {
    const port = stalePort(code)
    if (port) return getT()('linux.stale', { port: String(port) })
    if (code === 'desktop_conflict') return getT()('linux.desktopConflict')
    if (code === 'tunnel_unavailable') return getT()('linux.auth')
    if (code === 'tunnel_conflict') return getT()('linux.conflict')
    if (code === 'tunnel_failed') return getT()('linux.failed')
    if (code === 'keychain_unavailable') return getT()('linux.keyring')
    if (code === 'network_unavailable') return getT()('linux.unavailable')
  }
  const rule = /^invalid_rule:(\d+)$/.exec(String(code))
  if (rule) return getT()('policy.badRule', { line: rule[1] })
  return getT()(errors[String(code)] || 'network.error')
}

function decode(raw: NetworkEnvironment): NetworkEnvironment {
  const tunnel = raw.appProxy?.tunnel
  if (tunnel?.error) {
    tunnel.stalePort = stalePort(tunnel.error)
    tunnel.error = message(tunnel.error)
  }
  return { ...raw, choice: raw.choice ?? undefined, stage: raw.stage ?? undefined, error: raw.error ? message(raw.error) : '' }
}

type RouteEdit = { version: number; mode?: NetworkPolicy['mode'] }

async function action(action: 'enable' | 'stop' | 'save' | 'resume' | 'test' | 'select' | 'switch' | 'remove', profile?: NetworkProfile, choice?: NodeChoice, key?: ProfileKey, route?: RouteEdit) {
  try {
    const written = await invoke<ProfileKey | null>('network_action', { action, profile, choice, ...(key && { key }), ...(route && { route }) })
    return { success: true, key: written ?? undefined }
  } catch (error) {
    return { success: false, error: message(error) }
  }
}

function request<T>(command: string, args?: Record<string, unknown>) {
  return invoke<T>(command, args).catch(code => { throw new Error(message(code)) })
}

const network = {
  service: (action: ServiceAction) => request<ServiceStatus>('network_service', { action }),
  access: () => request<NetworkAccess>('network_access'),
  policy: (policy: NetworkPolicy, revision: string, rotate = false) => request<void>('network_policy', { policy, revision, rotate }),
  share: (address: string | null, version: number) => request<void>('network_share', { address, version }),
  copy: (kind: 'command' | 'secret' | 'lanKey', version: number) => request<void>('network_copy', { kind, version }),
  stop: () => action('stop'),
  testConnectivity: () => action('test'),
  traffic: (version: number) => invoke<NetworkRate | null>('network_traffic', { version }),
  state: () => invoke<NetworkEnvironment>('network_state').then(decode),
  profiles: () => invoke<ProfileList>('network_profiles').catch(code => { throw new Error(message(code)) }),
  switchProfile: (key: ProfileKey, route?: RouteEdit) => action('switch', undefined, undefined, key, route),
  remove: (key: ProfileKey) => action('remove', undefined, undefined, key),
  profile: (id?: string) => invoke<NetworkProfile | null>('network_profile', { id }).catch(code => { throw new Error(message(code)) }),
  enable: (profile: NetworkProfile) => action('enable', profile),
  save: (profile: NetworkProfile) => action('save', profile),
  cancel: () => cancel(),
  onChange: (callback: (state: NetworkEnvironment) => void) =>
    onEvent<NetworkEnvironment>('network-changed', state => callback(decode(state))),
}

function cancel(job?: string) {
  return invoke<void>('network_cancel', job ? { job } : {}).catch(() => {
    console.error('Could not cancel network operation')
  })
}

const nodes = {
  get: (id: string) => invoke<NodeCatalog>('network_catalog', { id }),
  import: (job: string, profile: NetworkProfile) => invoke<NodeCatalog>('network_import', { job, profile }),
  measure: (job: string, id: string, group: NodeGroup, relay: string | undefined, onProgress: (completed: number) => void) =>
    invoke<NodeDelay[]>('network_measure', { job, id, group, relay, progress: new Channel<number>(onProgress) }),
  cancel: (job: string) => cancel(job),
  select: (choice: NodeChoice | undefined, route?: RouteEdit) => action('select', undefined, choice, undefined, route),
  resume: () => action('resume'),
}

export const deviceTunnel = async (enabled: boolean, system = false, recoverPort?: number) => {
  try {
    await invoke('network_tunnel', { enabled, system, ...(enabled && system && recoverPort && { recoverPort }) })
    return { success: true }
  } catch (error) {
    return { success: false, error: message(error) }
  }
}

export const networkBridge = { network, nodes }
