import { useEffect, useState } from 'react'
import { validTimeZone, type DetectionSettings, type ExitLocation } from '../../../shared/detection'
import { useI18n } from '../../i18n'
import { useNetworkStore } from '../../stores/network'

function usePreferences() {
  const settings = useNetworkStore(s => s.environment.detection?.settings)
  const [error, setError] = useState(false)
  async function update(patch: Partial<DetectionSettings>) {
    if (!settings) return
    try {
      const result = await window.api.network.detection({ ...settings, ...patch })
      setError(!result.success)
    } catch { setError(true) }
  }
  return { settings, update, error }
}

export function DetectionConsent({ welcome = false }: { welcome?: boolean }) {
  const { settings, update, error } = usePreferences()
  const { t } = useI18n()
  if (!settings || settings.consent === 'enabled') return null
  return <div className={welcome ? 'terminal-notice' : 'detection-consent'}>
    <span>{t('detect.consent')}</span>
    <button className="settings-action" onClick={() => update({ consent: 'enabled' })}>{t('detect.allow')}</button>
    {settings.consent === 'ask' && <button className="settings-action"
      onClick={() => update({ consent: 'disabled' })}>{t('detect.skip')}</button>}
    {error && <span role="alert">{t('detect.saveError')}</span>}
  </div>
}

function LocalTime({ zone }: { zone: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  if (!validTimeZone(zone)) return null
  return <time>{new Date(now).toLocaleTimeString([], { timeZone: zone, hour12: false })}</time>
}

export function DetectionSummary({ compact = false }: { compact?: boolean }) {
  const state = useNetworkStore(s => s.environment.detection)
  const { t, language } = useI18n()
  if (!state) return null
  const { checking, report, effective, settings } = state
  const { shell, system, diagnostics } = report ?? {}
  const smart = settings.consent === 'enabled'
  const describe = (value?: ExitLocation | null) => {
    if (!value) return checking ? '…' : t('network.unverified')
    const name = new Intl.DisplayNames([language], { type: 'region' }).of(value.country)
    return <>
      {[name, value.city].filter(Boolean).join(' · ')}
      {compact ? <br /> : ' · '}
      <span>{value.maskedIp} · {value.latency}&#8239;ms</span>
    </>
  }
  return <div className="detection-summary">
    <div className="detection-heading">
      <strong>{smart ? t('detect.smart') : t('network.phase.off')}</strong>
      {smart && <button disabled={checking} onClick={() => window.api.network.refresh()}>
        {checking ? t('detect.checking') : t('detect.refresh')}
      </button>}
    </div>
    <dl>
      {smart && <>
        <dt>{t('detect.shell')}</dt><dd>{describe(shell)}</dd>
        <dt>{t('detect.system')}</dt><dd>{describe(system)}</dd>
      </>}
      <dt>{t('detect.effective')}</dt>
      <dd>{effective.timeZone} · <LocalTime zone={effective.timeZone} /></dd>
      <dt>LANG</dt><dd>{effective.language}</dd>
      {report && <><dt>{t('network.lastTest')}</dt><dd>{new Date(report.checkedAt).toLocaleTimeString(language, { hour12: false })}</dd></>}
    </dl>
    {report?.mismatch && <p className="detection-warning">{t('detect.mismatch')}</p>}
    {smart && report && !shell?.timeZone && !settings.timeZone && settings.matchTimeZone &&
      <p className="detection-warning">{t('detect.fallback')}</p>}
    {smart && settings.matchLanguage && report && !report.locale &&
      <p className="detection-warning">{t('detect.localeMissing')}</p>}
    {smart && !compact && <>
      <p>{t('detect.scope')}</p>
      <button disabled={checking} onClick={() => window.api.network.refresh(true)}>{t('detect.diagnose')}</button>
      {diagnostics && <>
        <dl>
          <dt>IPv4</dt><dd>{describe(diagnostics.ipv4)}</dd>
          <dt>IPv6</dt><dd>{describe(diagnostics.ipv6)}</dd>
          <dt>Cloudflare</dt><dd>{describe(diagnostics.alternate)}</dd>
        </dl>
        {diagnostics.different && <p className="detection-warning">{t('detect.split')}</p>}
      </>}
    </>}
  </div>
}

function ZoneInput({ value, save }: { value: string; save: (zone: string) => void }) {
  const { t } = useI18n()
  const [zone, setZone] = useState(value)
  useEffect(() => setZone(value), [value])
  const valid = !zone || validTimeZone(zone)
  return <>
    <div className="zone-editor">
      <input aria-label={t('detect.manual')} className="settings-select" value={zone}
        placeholder={t('detect.manual')} onChange={event => setZone(event.target.value.trim())}
        onKeyDown={event => { if (event.key === 'Enter' && valid) save(zone) }} />
      <button disabled={!valid || zone === value} onClick={() => save(zone)}>{t('detect.apply')}</button>
      {value && <button onClick={() => save('')}>{t('detect.reset')}</button>}
    </div>
    {!valid && <p role="alert">{t('detect.invalidZone')}</p>}
  </>
}

export function NetworkDetectionPanel() {
  const { t } = useI18n()
  const { settings, update, error } = usePreferences()
  const phase = useNetworkStore(s => s.environment.phase)
  const enabled = useNetworkStore(s => s.environment.enabled)
  if (!settings) return null
  const disable = <button className="detection-disable" onClick={() => update({ consent: 'disabled' })}>
    {t(enabled ? 'detect.revoke' : 'detect.disable')}
  </button>
  if (enabled || phase === 'connecting' || phase === 'stopping') {
    return settings.consent === 'enabled' ? <section className="network-detection">
      {t('detect.paused')} {disable}
      {error && <p role="alert">{t('detect.saveError')}</p>}
    </section> : null
  }
  return <section className="network-detection">
    {settings.consent !== 'enabled' ? <DetectionConsent /> : <>
      <DetectionSummary />
      <div className="detection-options">
        {(['matchTimeZone', 'matchLanguage', 'watch'] as const).map(key =>
          <label key={key}>
            <input type="checkbox" checked={key === 'matchTimeZone' && settings.timeZone ? false : settings[key]} disabled={key === 'matchTimeZone' && !!settings.timeZone}
              onChange={event => update({ [key]: event.target.checked })} />
            {t(`detect.${key}`)}
          </label>)}
      </div>
      <ZoneInput value={settings.timeZone} save={timeZone => update({ timeZone })} />
      {disable}
      {error && <p role="alert">{t('detect.saveError')}</p>}
    </>}
  </section>
}
