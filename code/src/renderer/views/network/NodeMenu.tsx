import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ProfileList } from '../../../shared/network'
import { testConnection, useNetworkStore } from '../../stores/network'
import { useI18n } from '../../i18n'
import { NodePicker } from '../settings/NodePicker'
import { applyRoute, currentScope, type RouteDraft } from './quickRoute'

type Action = 'apply' | 'stop' | 'resume' | 'test'

export function NodeMenu({ onSettings, pickNode = false }: { onSettings: () => void; pickNode?: boolean }) {
  const { t } = useI18n()
  const { environment, testing, applying, setApplying } = useNetworkStore()
  const { actualIp, latencyMs, tunnel, mode } = environment.appProxy ?? {}
  const { phase, choice, hasProfile, regional, version } = environment
  const [draft, setDraft] = useState<RouteDraft>({})
  const [expanded, expand] = useState(pickNode)
  const [measuring, setMeasuring] = useState(false)
  const [pending, setPending] = useState<Action>()
  const [initial, setInitial] = useState<ProfileList>()
  const [error, setError] = useState('')
  const mounted = useRef(false)
  const alert = useRef<HTMLParagraphElement>(null)
  const [service, setService] = useState(false)
  const windows = window.api.platform === 'win32'
  const direct = window.api.platform !== 'darwin'
  const scope = currentScope(environment)
  const target = draft.scope ?? scope
  const routing = draft.mode ?? mode
  const node = draft.choice ?? choice
  const nodeName = node?.nodes || node?.relay
  const stale = draft.scope && target === 'system' && tunnel?.stalePort
  const active = phase === 'on'
  const starting = tunnel?.phase === 'starting'
  const busy = phase === 'connecting' || phase === 'stopping' || starting || tunnel?.phase === 'stopping'
  const locked = busy || applying || testing || !!pending
  const profiles = environment.profiles ?? initial
  const switching = !!(draft.mode || draft.profile || draft.choice)
  const dirty = switching || !!draft.scope
  const ready = !!window.api.deviceTunnel && !!tunnel && (direct || service || scope !== 'app')
  const status = environment.stage ? t(`network.stage.${environment.stage}`) : busy ? t('nodes.deviceBusy')
    : active ? t(actualIp ? 'network.connected' : 'network.unverified') : t(`network.phase.${phase}`)

  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (direct || !window.api.deviceTunnel) return
    let current = true
    window.api.network.service('inspect').then(state => {
      if (current) setService(state === 'enabled' || state === 'ready')
    }).catch(() => {})
    return () => { current = false }
  }, [direct])
  useEffect(() => {
    if (!hasProfile || environment.profiles) return
    let current = true
    window.api.network.profiles().then(list => {
      if (current) setInitial(list)
    }).catch(() => { if (current) setError(t('nodes.storage')) })
    return () => { current = false }
  }, [hasProfile, environment.profiles, t])

  useLayoutEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' })
  }, [error])
  const reset = () => {
    setDraft({})
    setPending(undefined)
    setError('')
  }
  useLayoutEffect(reset, [version, scope, mode, tunnel?.stalePort])
  const update = (patch: RouteDraft) => {
    setError('')
    setPending(undefined)
    setDraft(previous => ({ ...previous, ...patch }))
  }
  const act = async (action: Action, confirmed = false) => {
    if (useNetworkStore.getState().applying) return
    if (action !== 'test') setApplying(true)
    setPending(undefined)
    setError('')
    try {
      if (!confirmed && action !== 'test' && (action !== 'apply' || switching)) {
        const warn = await window.api.browser?.hasWindows()
        const current = useNetworkStore.getState().environment
        if (!mounted.current || current.version !== version || current.phase !== phase || currentScope(current) !== scope) return
        if (warn) { setPending(action); return }
      }
      if (action === 'apply') await applyRoute(environment, draft)
      else {
        const result = action === 'stop' ? await window.api.network.stop()
          : action === 'resume' ? await window.api.nodes.resume() : await testConnection()
        if (result && !result.success) throw Error(result.error || t('network.error'))
      }
      if (action !== 'test') reset()
    } catch (e) {
      const message = e instanceof Error ? e.message : t('network.error')
      if (mounted.current) {
        reset()
        setError(message)
      } else window.dispatchEvent(new CustomEvent('network-error', { detail: message }))
    } finally {
      if (action !== 'test') setApplying(false)
    }
  }

  return <div className="node-menu quick-menu">
    <div className="quick-head">
      <div>
        <div className="quick-title"><strong>{t('settings.network')}</strong>
          <span role="status" className="network-status" data-phase={phase}>{status}</span></div>
        {active && <div className="node-exit">
          {actualIp && <span>{t('network.exitIp')} {actualIp}</span>}
          {'timeZone' in regional && <span>{regional.timeZone}</span>}
          {latencyMs != null && <span>{latencyMs} ms</span>}
        </div>}
      </div>
      {busy ? (starting || phase === 'connecting') && <button className="settings-action" onClick={() => void window.api.network.cancel()}>{t('network.cancel')}</button>
        : active || hasProfile ? <button className={'settings-action' + (active ? '' : ' primary')}
          disabled={locked || measuring || dirty} onClick={() => void act(active ? 'stop' : 'resume')}>{t(active ? 'net.disconnect' : 'nodes.connect')}</button> : null}
    </div>
    <div className="quick-body">
      {!active && !busy && !hasProfile && <button className="settings-action primary" onClick={onSettings}>{t('nodes.add')}</button>}
      {profiles && profiles.items.length > 1 && <label className="quick-row">
        <strong>{t('profiles.title')}</strong>
        <select data-testid="profile-switch" className="settings-select" value={draft.profile?.key.id ?? profiles.selected ?? ''}
          disabled={locked || measuring} onChange={e => {
            const next = profiles.items.find(item => item.key.id === e.target.value)
            expand(false)
            update({ profile: next?.key.id === profiles.selected ? undefined : next, choice: undefined })
          }}>
          {profiles.items.map(item => <option key={item.key.id} value={item.key.id}>{item.name}</option>)}
        </select>
      </label>}
      {node && !draft.profile && <div className="quick-row">
        <strong>{t('net.node')}</strong>
        {active ? <button className="settings-action quick-pick" data-testid="pick-node" aria-expanded={expanded}
          disabled={locked} onClick={() => expand(!expanded)} title={[node.nodes, node.relay].filter(Boolean).join(' · ')}>
          <span dir="auto">{nodeName}</span><span aria-hidden="true">{expanded ? '⌃' : '⌄'}</span>
        </button> : <span className="node-saved">{nodeName}</span>}
      </div>}
      {(active || busy) && node && expanded && !draft.profile && <NodePicker choice={node} disabled={locked} onMeasuring={setMeasuring}
        onChange={next => {
          update({ choice: next.nodes === choice?.nodes && next.relay === choice?.relay ? undefined : next })
        }} />}
      {active && ready && !tunnel.cleanupPending && <div className="quick-field" data-testid="active-scope" data-scope={scope}>
        <strong>{t('net.scope')}</strong> <small>{t('net.scopeHint')}</small>
        <div className="quick-options" role="group" aria-label={t('net.scope')}>
          {(['app', 'system', 'tun'] as const).map(value => <button key={value} data-testid={'scope-' + value}
            disabled={locked || (!actualIp && value !== 'app')} aria-pressed={target === value}
            onClick={() => update({ scope: value === scope ? undefined : value })}>
            {t(value === 'app' ? 'net.app' : value === 'system' ? 'policy.system' : 'linux.tun')}</button>)}
        </div>
        <p>{t(target === 'app' ? 'net.appHint' : target === 'system' ? direct ? (windows ? 'windows.systemHint' : 'linux.systemHint') : 'net.systemHint'
          : direct ? 'linux.tunHint' : 'nodes.deviceOn')}</p>
      </div>}
      {active && mode && <div className="quick-field" data-testid="active-routing" data-mode={mode}>
        <strong>{t('policy.mode')}</strong> <small>{t('net.routeHint')}</small>
        <div className="quick-options" role="group" aria-label={t('policy.mode')}>
          {(['rules', 'global'] as const).map(value => <button key={value} aria-pressed={routing === value} disabled={locked}
            data-testid={'mode-' + value} onClick={() => update({ mode: value === mode ? undefined : value })}>
            {t(value === 'rules' ? 'policy.rules' : 'net.global')}</button>)}
        </div>
        <p>{t(routing === 'rules' ? 'policy.rulesHint' : 'policy.globalHint')}</p>
      </div>}
      {tunnel?.error && error !== tunnel.error && <p role="alert" className="node-error">{tunnel.error}</p>}
      {error || environment.error ? <p ref={alert} role="alert" className="node-error">{error || environment.error}
        {active && actualIp && choice && <span className="node-kept">{t('nodes.kept')} · {choice.nodes || choice.relay}</span>}
      </p> : null}
    </div>
    <div className="quick-footer">
      {pending ? <>
        <p>{t('network.browserWarning')}</p>
        <button className="settings-action" onClick={() => setPending(undefined)}>{t('network.cancel')}</button>
        <button className="settings-action primary" data-testid="confirm-node-switch"
          onClick={() => void act(pending, true)}>{t(pending === 'stop' ? 'network.disable' : 'network.proceed')}</button>
      </> : dirty ? <>
        <p className="quick-preview">
          <strong>{t('policy.pending')}</strong> <span className="node-saved">{[draft.profile?.name, draft.choice?.nodes, draft.choice?.relay].filter(Boolean).join(' · ')}</span>
          {draft.scope && <span>{t(target === 'app' ? 'net.release' : target === 'system'
            ? direct ? (windows ? 'windows.systemConsent' : 'linux.systemConsent') : 'policy.systemConsent' : direct ? 'linux.tunConsent' : 'nodes.deviceConsent')}</span>}
          {draft.mode && <span>{t(direct ? 'linux.apply' : 'policy.applyWarn')}</span>}
        </p>
        <button className="settings-action" disabled={locked} onClick={reset}>{t('net.undo')}</button>
        <button data-testid="apply-route" className="settings-action primary" disabled={locked || measuring}
          onClick={() => void act('apply')}>{t(stale ? 'linux.recover' : direct && draft.scope === 'tun' ? 'net.authorize' : 'net.apply')}</button>
      </> : <>
        <button className="quick-manage" disabled={locked || measuring} onClick={onSettings}>{t('net.manage')} ›</button>
        {active && <button className="settings-action" disabled={locked || measuring} onClick={() => void act('test')}>
          {t(testing ? 'network.testing' : 'net.test')}</button>}
      </>}
    </div>
  </div>
}
