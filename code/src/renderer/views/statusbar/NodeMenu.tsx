import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { NodeChoice, ProfileList, ProfileSummary } from '../../../shared/network'
import { useNetworkStore } from '../../stores/network'
import { useI18n } from '../../i18n'
import { DeviceTunnel } from '../settings/DeviceTunnel'
import { NodePicker } from '../settings/NodePicker'

type MenuAction = NodeChoice | ProfileSummary | 'stop' | 'resume'

export function NodeMenu({ onSettings }: { onSettings: () => void }) {
  const { t } = useI18n()
  const linux = window.api.platform === 'linux'
  const { environment, testing, setTesting } = useNetworkStore()
  const { actualIp, latencyMs } = environment.appProxy ?? {}
  const { phase, choice, hasProfile, regional } = environment
  const [measuring, setMeasuring] = useState(false)
  const [acting, setActing] = useState(false)
  const attempt = useRef(0)
  const [pending, setPending] = useState<MenuAction>()
  const [initial, setInitial] = useState<ProfileList>()
  const [error, setError] = useState('')
  const busy = phase === 'connecting' || phase === 'stopping'
  const active = phase === 'on'
  const locked = busy || acting || testing || !!pending
  const profiles = environment.profiles ?? initial
  const target = typeof pending !== 'object' ? undefined : 'key' in pending ? pending.name
    : pending.nodes !== choice?.nodes ? pending.nodes : pending.relay
  useEffect(() => {
    if (!hasProfile || environment.profiles) return
    let current = true
    window.api.network.profiles().then(list => {
      if (current) setInitial(list)
    }).catch(() => { if (current) setError(t('nodes.storage')) })
    return () => { current = false }
  }, [hasProfile, environment.profiles, t])
  // A failed switch goes on → connecting → on without changing the
  // version. Keep its error visible until a new action or route replaces it.
  useLayoutEffect(() => {
    setPending(undefined)
    setError('')
    setActing(false)
    return () => { attempt.current++ }
  }, [environment.version])
  useLayoutEffect(() => { if (busy) setPending(undefined) }, [busy])
  useLayoutEffect(() => { if (measuring) setError('') }, [measuring])
  const act = async (action: MenuAction, confirmed = false) => {
    const id = ++attempt.current
    setActing(true)
    setError('')
    setPending(undefined)
    try {
      const confirm = !confirmed && await window.api.browser?.hasWindows()
      if (id !== attempt.current || useNetworkStore.getState().environment.phase !== phase) return
      if (confirm) {
        setPending(action)
        return
      }
      const result = action === 'stop' ? await window.api.network.stop()
        : action === 'resume' ? await window.api.nodes.resume()
          : 'key' in action ? await window.api.network.switchProfile(action.key) : await window.api.nodes.select(action)
      if (!result.success && id === attempt.current) setError(result.error || t('network.error'))
    } catch {
      if (id === attempt.current) setError(t('network.error'))
    } finally {
      if (id === attempt.current) setActing(false)
    }
  }
  const test = async () => {
    setTesting(true)
    setError('')
    try {
      const result = await window.api.network.testConnectivity()
      if (!result.success) setError(result.error || t('network.error'))
    } catch { setError(t('network.error')) }
    finally { setTesting(false) }
  }
  return <div className="node-menu">
    <div className="node-head">
      <strong role="status" className="network-status" data-phase={phase}>{environment.stage
        ? t(`network.stage.${environment.stage}`) : active && !actualIp ? t('network.unverified') : t(`network.phase.${phase}`)}</strong>
      <button disabled={locked} onClick={onSettings}>{t('detect.settings')}</button>
    </div>
    {profiles && profiles.items.length > 0 && <select
      data-testid="profile-switch" className="settings-select" aria-label={t('profiles.title')}
      value={profiles.selected ?? ''} disabled={locked || measuring}
      onChange={e => {
        const next = profiles.items.find(item => item.key.id === e.target.value)
        if (next && next.key.id !== profiles.selected) void act(next)
      }}>
      {profiles.items.map(item => <option key={item.key.id} value={item.key.id}>{item.name}</option>)}
    </select>}
    {window.api.deviceTunnel && <DeviceTunnel expanded />}
    {active && <div className="node-exit">
      <div>{t('network.exitIp')} · {actualIp || t('network.unverified')}{latencyMs != null && ' · ' + latencyMs + ' ms'}</div>
      <button onClick={() => void test()} disabled={locked || measuring}>{t(testing ? 'network.testing' : 'network.testNow')}</button>
    </div>}
    {active && actualIp && regional.source !== 'system' &&
      <div className="network-region-hint" data-testid="active-region">
        {'locale' in regional ? t(linux ? 'linux.active' : 'region.active', { locale: regional.locale, zone: regional.timeZone }) : t(linux ? 'linux.unknown' : 'region.unknown')}
      </div>}
    {choice && (active || busy) && <NodePicker immediate choice={choice} disabled={locked} onMeasuring={setMeasuring}
      onChange={next => {
        if (next.nodes !== choice.nodes || next.relay !== choice.relay) void act(next)
      }} />}
    {phase === 'off' && (hasProfile ? <>
      <div className="node-saved">{choice?.nodes || (choice?.relay ? t('nodes.relay') + ' · ' + choice.relay : t('nodes.saved'))}</div>
    </> : <button className="settings-action" onClick={onSettings}>{t('nodes.add')}</button>)}
    {(error || environment.error) && <p role="alert" className="node-error">{environment.error || error}
      {active && actualIp && choice && <span className="node-kept">{t('nodes.kept')} · {choice.nodes || choice.relay}</span>}
    </p>}
    {pending && !busy ? <>
      {target && <strong className="node-saved">{t('nodes.switchTo')} · {target}</strong>}
      <p>{t('network.browserWarning')}</p>
      <div className="node-tools">
        <button className="settings-action" onClick={() => setPending(undefined)}>{t('network.cancel')}</button>
        <button className="settings-action primary" data-testid="confirm-node-switch" onClick={() => void act(pending, true)}>{t('network.proceed')}</button>
      </div>
    </> : <>
      {(phase === 'off' || phase === 'error') && hasProfile && <button className="settings-action primary" disabled={locked} onClick={() => void act('resume')}>{t('nodes.connect')}</button>}
      {(active || phase === 'error') && <button className="settings-action" disabled={locked || measuring}
        onClick={() => void act('stop')}>{t('network.disable')}</button>}
      {phase === 'connecting' && <button className="settings-action" onClick={() => void window.api.network.cancel()}>{t('network.cancel')}</button>}
    </>}
  </div>
}
