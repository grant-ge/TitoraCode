import { useEffect, useRef, useState } from 'react'
import { testConnection, useNetworkStore } from '../../stores/network'
import { useI18n } from '../../i18n'
import { NetworkPopover } from './NetworkPopover'
import { TrafficRate } from './TrafficRate'
import './network.css'

export type NetworkPanel = 'overview' | 'nodes' | null

export function NetworkIndicator({ panel, setPanel, onSettings }: {
  panel: NetworkPanel
  setPanel: (value: NetworkPanel) => void
  onSettings: () => void
}) {
  const { t } = useI18n()
  const { environment, testing, applying } = useNetworkStore()
  const [checked, setChecked] = useState(false)
  useEffect(() => {
    if (!checked) return
    const timer = setTimeout(() => setChecked(false), 2200)
    return () => clearTimeout(timer)
  }, [checked])
  useEffect(() => { setChecked(false) }, [environment.version, environment.phase])
  useEffect(() => { if (testing) setChecked(false) }, [testing])
  const { phase, stage, choice, regional } = environment
  const { actualIp, latencyMs, mode, tunnel, access } = environment.appProxy ?? {}
  const anchor = useRef<HTMLButtonElement>(null)
  const active = phase === 'on'
  const error = phase === 'error' || !!environment.error || tunnel?.phase === 'error'
  const scope = tunnel?.phase === 'on' ? t(tunnel.system ? 'policy.system' : 'linux.tun') : t('net.app')
  const changing = tunnel?.phase === 'starting' || tunnel?.phase === 'stopping'
  const state = changing ? t('nodes.deviceBusy') : stage ? t(`network.stage.${stage}`) : !active ? t(`network.phase.${phase}`)
    : testing ? t('network.testing') : !actualIp ? t('network.unverified') : scope
  const latency = active ? (actualIp && latencyMs != null ? latencyMs : '—') + ' ms' : null
  const policy = active && mode && t(mode === 'rules' ? 'policy.rules' : 'policy.global')
  const status = error ? 'error' : !active || testing ? 'idle' : !actualIp ? 'warning' : 'connected'
  const check = async () => {
    setChecked(false)
    try {
      const result = await testConnection()
      if (!result) return
      if (!result.success) throw new Error(result.error || t('network.error'))
      const current = useNetworkStore.getState().environment
      if (current.version === environment.version && current.phase === 'on') setChecked(true)
    } catch (err) {
      const detail = err instanceof Error ? err.message : t('network.error')
      window.dispatchEvent(new CustomEvent('network-error', { detail }))
    }
  }
  const checkTitle = t(testing ? 'network.testing' : checked ? 'network.connected' : 'net.test')
  const title = [t('settings.network'), state, policy, choice?.nodes || choice?.relay,
    'timeZone' in regional && regional.timeZone, latency, environment.error || tunnel?.error].filter(Boolean).join(' · ')
  return <>
    <button className="network-indicator" aria-expanded={!!panel} aria-haspopup="dialog"
      ref={anchor} data-testid="network-indicator" onClick={() => setPanel(panel ? null : 'overview')}
      title={title} aria-label={title} aria-describedby={active ? 'network-rates' : undefined}>
      <span className="network-light" data-status={status} />
      {error && <b className="network-warning">!</b>}
      {access?.lan && <span>LAN</span>}
      <span className="network-state">{state}</span>
      {policy && <span className="network-mode">· {policy}</span>}
      {active && <TrafficRate key={environment.version} version={environment.version} />}
      {latency && <span className="network-latency" data-testid="network-latency">{latency}</span>}
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4"><path d="m2 4 4 4 4-4" /></svg>
    </button>
    {active && <button className="network-check" data-testid="network-check" type="button"
      disabled={applying || testing || changing || !!stage} aria-busy={testing}
      data-checked={checked} onClick={() => void check()} title={checkTitle} aria-label={t('net.test')}>
      <svg width="16" height="16" viewBox="0 0 24 24" stroke="currentColor" fill="none"
        strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={testing ? 'M21 12a9 9 0 1 1-9-9' : checked ? 'm4 12 5 5L20 6' : 'M2 12h5l3-8 4 16 3-8h5'} />
      </svg>
      <span aria-live="polite">{checked ? t('net.passed') : t('net.check')}</span>
    </button>}
    {panel && <NetworkPopover anchorEl={anchor.current} pickNode={panel === 'nodes'}
      onSettings={() => { setPanel(null); onSettings() }}
      onClose={() => setPanel(null)} />}
  </>
}
