import type { NetworkEnvironment, NetworkPolicy, NodeChoice, ProfileSummary } from '../../../shared/network'
import { getT } from '../../i18n'

export type Scope = 'app' | 'system' | 'tun'
export interface RouteDraft {
  scope?: Scope
  mode?: NetworkPolicy['mode']
  choice?: NodeChoice
  profile?: ProfileSummary
}

export function currentScope(env: NetworkEnvironment): Scope {
  const tunnel = env.appProxy?.tunnel
  return tunnel?.phase === 'on' ? (tunnel.system ? 'system' : 'tun') : 'app'
}

// Validate the node and policy in one native transaction before touching the
// desktop. A rejected candidate must leave the old device route in place.
export async function applyRoute(base: NetworkEnvironment, draft: RouteDraft) {
  const t = getT()
  const { network, nodes, deviceRoute } = window.api
  const check = (result: { success: boolean; error?: string }) => {
    if (!result.success) throw Error(result.error || t('network.error'))
  }
  let version = base.version
  if (draft.profile || draft.choice || draft.mode) {
    const edit = { version, mode: draft.mode }
    check(draft.profile ? await network.switchProfile(draft.profile.key, base.phase === 'on' ? edit : undefined)
      : await nodes.select(draft.choice, edit))
    version++
  }
  const scope = draft.scope
  if (!scope || scope === currentScope(base)) return
  const verify = async (expected: Scope) => {
    const state = await network.state()
    const tunnel = state.appProxy?.tunnel
    if (state.version !== version || state.phase !== 'on' || !tunnel || tunnel.cleanupPending ||
        currentScope(state) !== expected || !['on', 'off', 'error'].includes(tunnel.phase) ||
        (scope !== 'app' && !state.appProxy?.actualIp)) throw Error(t('profiles.stale'))
    return tunnel
  }
  const before = currentScope(base)
  let tunnel = await verify(before)
  if (before !== 'app') {
    check(await deviceRoute(false, before === 'system'))
    if (scope === 'app') return
    tunnel = await verify('app')
  }
  // Never consent to reclaiming a different GNOME proxy than the one shown.
  const port = scope === 'system' ? tunnel.stalePort : undefined
  if (port !== undefined && port !== base.appProxy?.tunnel?.stalePort) throw Error(t('profiles.stale'))
  check(await deviceRoute(true, scope === 'system', port))
}
