import { useEffect, useRef, useState } from 'react'
import type { NetworkAccess, NetworkPolicy } from '../../../shared/network'
import { useI18n } from '../../i18n'
import { useNetworkStore } from '../../stores/network'
import { DeviceTunnel } from './DeviceTunnel'

type Page = 'routing' | 'ports' | 'mac'
type Confirmation = 'share' | 'rotate' | 'apply' | 'secret' | 'lanKey'

export function ProxySettings({ dirty, visible }: { dirty: (changed: boolean) => void; visible: boolean }) {
  const { t } = useI18n()
  const environment = useNetworkStore(s => s.environment)
  const { access } = environment.appProxy ?? {}
  const api = window.api.network
  const [saved, setSaved] = useState<NetworkAccess>()
  const [draft, setDraft] = useState<NetworkPolicy>()
  const [page, setPage] = useState<Page>('routing')
  const [ip, setIp] = useState('')
  const [confirmation, confirm] = useState<Confirmation>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const generation = useRef(0)
  const changed = JSON.stringify(saved?.policy) !== JSON.stringify(draft)
  const busy = pending || !!environment.stage
  const update = (patch: Partial<NetworkPolicy>) => {
    setDraft(previous => previous && { ...previous, ...patch })
    confirm(undefined)
    setError('')
    setMessage('')
  }
  const load = async (reset: boolean) => {
    const current = ++generation.current
    const result = await api.access()
    if (current !== generation.current) return
    setSaved(result)
    setIp(result.addresses[0] || '')
    if (reset) setDraft(result.policy)
  }
  const run = async (action: () => Promise<void>) => {
    setPending(true)
    setError('')
    setMessage('')
    confirm(undefined)
    try { await action() }
    catch (e) { setError(e instanceof Error ? e.message : t('network.error')) }
    finally { setPending(false) }
  }
  useEffect(() => { dirty(changed) }, [changed, dirty])
  useEffect(() => {
    if (visible && !changed && !pending) void run(() => load(true))
    else confirm(undefined)
  }, [visible])
  useEffect(() => { confirm(undefined) }, [environment.version, access?.lan, page])
  if (!saved || !draft) return <div className="settings-scroll">
    <p role="status">{error || t('network.loading')}</p>
    {error && <button className="settings-action" onClick={() => void run(() => load(true))}>{t('policy.refresh')}</button>}
  </div>

  const apply = async (rotate = false) => {
    if (draft.port < 1024 || draft.port > 65535 || !Number.isInteger(draft.port)) throw Error(t('policy.badPort'))
    await api.policy(draft, saved.revision, rotate)
    await load(true)
    setMessage(t('network.saved'))
  }
  const copy = async (kind: 'command' | 'secret' | 'lanKey') => {
    if (!access?.port) return
    await api.copy(kind, environment.version)
    setMessage(t('policy.copied'))
  }
  const proceed = async () => {
    switch (confirmation) {
      case 'share': return api.share(ip, environment.version)
      case 'rotate': return apply(true)
      case 'apply': return apply()
      case 'secret':
      case 'lanKey': return copy(confirmation)
    }
  }
  const toggle = (name: 'extras' | 'fixed') => <button type="button" className="desktop-switch" role="switch"
    aria-label={t(name === 'extras' ? 'policy.extras' : 'policy.fixed')} aria-checked={draft[name]}
    onClick={() => update({ [name]: !draft[name] })} />
  return <div className="network-settings proxy-settings">
    <div className="policy-tabs">
      {(['routing', 'ports', 'mac'] as const).map(key => <button key={key} aria-pressed={page === key}
        onClick={() => { setPage(key); setMessage(''); setError('') }}>{t(`policy.${key}`)}</button>)}
    </div>
    <fieldset key={page} disabled={busy || !!confirmation} className="policy-body settings-scroll">
      {page === 'routing' && <>
        <div className="policy-line">
          <div><strong>{t('policy.scope')}</strong><p>{t('policy.scopeHint')}</p></div>
        </div>
        <div className="policy-line">
          <div><strong>{t('policy.extras')}</strong><p>{t('policy.extraHint')}</p></div>
          {toggle('extras')}
        </div>
        <div className="policy-line">
          <div><strong>{t('policy.mode')}</strong><p>{t(draft.mode === 'rules' ? 'policy.rulesHint' : 'policy.globalHint')}</p></div>
          <select className="settings-select" aria-label={t('policy.mode')} value={draft.mode}
            onChange={e => update({ mode: e.target.value === 'global' ? 'global' : 'rules' })}>
            <option value="rules">{t('policy.rules')}</option><option value="global">{t('policy.global')}</option>
          </select>
        </div>
        <label><strong>{t('policy.custom')}</strong>
          <textarea className="settings-input" spellCheck={false} value={draft.rules} maxLength={16384}
            placeholder={'reject ads.example.org\ndirect *.example.org\nproxy 203.0.113.0/24'}
            onChange={e => update({ rules: e.target.value })} />
        </label>
        <p>{t('policy.ruleHint')}</p>
      </>}
      {page === 'ports' && <>
        <div className="policy-line">
          <div><strong>{t('policy.fixed')}</strong><p>{t('policy.fixedHint')}</p></div>{toggle('fixed')}
        </div>
        <div className="policy-line">
          <strong>{t('policy.port')}</strong>
          <input aria-label={t('policy.port')} className="settings-input" inputMode="numeric" maxLength={5} disabled={!draft.fixed}
            value={draft.port || ''} onChange={e => { if (/^\d*$/.test(e.target.value)) update({ port: Number(e.target.value) }) }} />
        </div>
        {access?.port ? <>
          <strong>127.0.0.1:{access.port} · local</strong>
          <div className="policy-tools">
            <button className="settings-action" onClick={() => void run(() => copy('command'))}>{t('policy.command')}</button>
            <button className="settings-action" onClick={() => confirm('secret')}>{t('policy.secret')}</button>
            <button className="settings-action" disabled={changed} onClick={() => confirm('rotate')}>{t('policy.rotate')}</button>
          </div>
          <p>{t('policy.auth')}</p>
          <div className="policy-line"><strong>{t('policy.share')}</strong>
            {access.lan ? <button className="settings-action danger" onClick={() => void run(() => api.share(null, environment.version))}>{t('policy.stop')}</button>
              : <div className="policy-tools">
                <select className="settings-select" value={ip} aria-label={t('policy.share')}
                  onChange={e => setIp(e.target.value)}>{saved.addresses.map(a => <option key={a}>{a}</option>)}</select>
                <button className="settings-action" disabled={!ip || changed} onClick={() => confirm('share')}>{t('policy.start')}</button>
              </div>}
          </div>
          {access.lan ? <div className="policy-line"><strong>{access.lan}:{access.port} · share</strong>
            <button className="settings-action" onClick={() => confirm('lanKey')}>{t('policy.lanKey')}</button></div>
            : !ip && <p>{t('policy.badLan')}</p>}
          {!access.lan && <button className="settings-action" disabled={changed} onClick={() => void run(() => load(true))}>{t('policy.refresh')}</button>}
        </> : <p>{t('policy.inactive')}</p>}
      </>}
      {page === 'mac' && <>
        <div className="policy-line">
          <strong>{t(saved.service ? 'policy.ready' : 'policy.missing')}</strong>
          <button className="settings-action" disabled={changed} onClick={() => void run(() => load(true))}>{t('policy.refresh')}</button>
        </div>
        {saved.service && <DeviceTunnel expanded />}
        <p>{t('policy.macHint')}</p>
        <p>{t('policy.install')}</p>
        <button className="settings-action" onClick={() => void run(() => window.api.shell.openExternal('https://github.com/grant-ge/TitoraCode/releases'))}>{t('policy.packages')}</button>
      </>}
    </fieldset>
    <div className="policy-footer">
      <p role="status" className={error ? 'node-error' : ''}>{error || (confirmation ?
        t(confirmation === 'share' ? 'policy.shareWarn' : confirmation === 'apply' ? 'policy.applyWarn'
          : confirmation === 'rotate' ? 'policy.rotateWarn' : 'policy.secretWarn') : message || (changed ? t('policy.pending') : t('policy.all')))}</p>
      {confirmation ? <>
        <button className="settings-action" onClick={() => confirm(undefined)}>{t('network.cancel')}</button>
        <button className="settings-action primary" onClick={() => void run(proceed)}>{t('policy.confirm')}</button>
      </> : <>
        {changed && <button className="settings-action" disabled={busy} onClick={() => void run(() => load(true))}>{t('profiles.discard')}</button>}
        <button className="settings-action primary" disabled={busy || !changed}
          onClick={() => environment.enabled ? confirm('apply') : void run(() => apply())}>{t('policy.apply')}</button>
      </>}
    </div>
  </div>
}
