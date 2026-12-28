import { useRef } from 'react'
import { useNetworkStore } from '../../stores/network'
import { useI18n } from '../../i18n'
import { NetworkPopover } from './NetworkPopover'
import './network.css'

export type NetworkPanel = 'overview' | 'nodes' | null

export function NetworkIndicator({ panel, setPanel, onSettings }: {
  panel: NetworkPanel
  setPanel: (value: NetworkPanel) => void
  onSettings: () => void
}) {
  const { t } = useI18n()
  const { environment, testing } = useNetworkStore()
  const { phase, stage, choice, regional } = environment
  const { actualIp, latencyMs, mode, tunnel, access } = environment.appProxy ?? {}
  const anchor = useRef<HTMLButtonElement>(null)
  const active = phase === 'on'
  const error = phase === 'error' || !!environment.error || tunnel?.phase === 'error'
  const scope = tunnel?.phase === 'on' ? t(tunnel.system ? 'policy.system' : 'linux.tun') : t('net.app')
  const changing = tunnel?.phase === 'starting' || tunnel?.phase === 'stopping'
  const state = changing ? t('nodes.deviceBusy') : stage ? t(`network.stage.${stage}`) : !active ? t(`network.phase.${phase}`)
    : testing ? t('network.testing') : !actualIp ? t('network.unverified') : scope
  const latency = active && actualIp && latencyMs != null ? latencyMs + ' ms' : null
  const policy = active && mode && t(mode === 'rules' ? 'policy.rules' : 'policy.global')
  const status = error ? 'error' : !active || testing ? 'idle' : !actualIp ? 'warning' : 'connected'
  const title = [t('settings.network'), state, policy, choice?.nodes || choice?.relay,
    'timeZone' in regional && regional.timeZone, latency, environment.error || tunnel?.error].filter(Boolean).join(' · ')
  return <>
    <button className="network-indicator" aria-expanded={!!panel} aria-haspopup="dialog"
      ref={anchor} data-testid="network-indicator" onClick={() => setPanel(panel ? null : 'overview')}
      title={title} aria-label={title}>
      <span className="network-light" data-status={status} />
      {error && <b className="network-warning">!</b>}
      {access?.lan && <span>LAN</span>}
      <span className="network-state">{state}</span>
      {policy && <span className="network-mode">· {policy}</span>}
      {latency && <span className="network-latency" data-testid="network-latency">{latency}</span>}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="m2 4 4 4 4-4" /></svg>
    </button>
    {panel && <NetworkPopover anchorEl={anchor.current} pickNode={panel === 'nodes'}
      onSettings={() => { setPanel(null); onSettings() }}
      onClose={() => setPanel(null)} />}
  </>
}
