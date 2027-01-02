export function isSubscription(url: string) {
  const parsed = new URL(url)
  return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username &&
    !(parsed.port && parsed.pathname === '/' && !parsed.search)
}

export interface NodeChoice {
  id: string
  nodes?: string
  relay?: string
}

export interface NodeCatalog {
  id: string
  nodes: string[]
  relay: string[]
}

export type NodeGroup = 'nodes' | 'relay'
export type NodeDelay = { name: string; delay: number | null }

export interface ProfileKey {
  id: string
  revision: string
}

export interface ProfileSummary {
  key: ProfileKey
  name: string
}

export interface ProfileList {
  selected: string | null
  items: ProfileSummary[]
}

export interface NetworkProfile {
  key?: ProfileKey
  name?: string
  choice?: NodeChoice
  proxyUrl: string
  tunnelUrl: string
  exitIp: string
  region: string
}

export type NetworkStage = 'preparing' | 'switching' | 'verifying' | 'cancelling'

export interface NetworkPolicy {
  mode: 'rules' | 'global'
  extras: boolean
  fixed: boolean
  port: number
  rules: string
}

export type ServiceAction = 'inspect' | 'check' | 'register' | 'settings' | 'unregister' | 'repair'
export type ServiceStatus = 'unsupported' | 'missing' | 'conflict' | 'unregistered' | 'pending'
  | 'enabled' | 'ready' | 'busy' | 'repair' | 'failed'

export interface NetworkAccess {
  policy: NetworkPolicy
  revision: string
  addresses: string[]
}

// Only the effective settings are public. The expected mode lives on the profile.
export type RegionalEnvironment =
  | { source: 'system' | 'unresolved' }
  | { source: 'zone'; timeZone: string }
  | { source: 'manual' | 'exit'; id: string; locale: string; timeZone: string }

// Bytes per second through the current workspace core.
export type NetworkRate = { up: number; down: number }

export interface NetworkEnvironment {
  regional: RegionalEnvironment
  appProxy?: {
    key: string
    actualIp: string | null
    latencyMs: number | null
    access?: { port: number | null; lan: string | null }
    mode?: NetworkPolicy['mode']
    extras?: boolean
    tunnel?: { cleanupPending?: boolean; system?: boolean; stalePort?: number; phase: 'off' | 'on' | 'starting' | 'stopping' | 'error'; error: string }
  }
  hasProfile?: boolean
  profiles?: ProfileList | null
  choice?: NodeChoice
  stage?: NetworkStage
  enabled: boolean
  version: number
  phase: 'off' | 'connecting' | 'on' | 'stopping' | 'error'
  error: string
}

export const systemEnvironment: NetworkEnvironment = {
  enabled: false, version: 0, phase: 'off', regional: { source: 'system' }, error: '',
}
