import { useEffect, useState } from 'react'
import type { Engine, CliInfo, CliDiagnostic } from '../../../shared/terminal'
import type { Change, Inventory } from '../../tauri/versions'
import { useCliVersions } from '../../stores/cliVersions'
import { useNetworkStore } from '../../stores/network'
import { useI18n, type TranslationKey } from '../../i18n'

const names = { claude: 'Claude Code', codex: 'Codex' }
const stable = /^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}$/

function VersionPicker({ engine, busy }: { engine: Engine; busy: boolean }) {
  const { t } = useI18n()
  const { revision, pending, result, run, cancel } = useCliVersions()
  const [data, setData] = useState<Inventory>()
  const [target, setTarget] = useState('latest')
  const [input, setInput] = useState('')
  const [failed, setFailed] = useState(false)
  const [retry, setRetry] = useState(0)
  const version = input.trim()
  const custom = target === 'custom'
  const invalid = custom && !stable.test(version)
  const error = result?.engine === engine && result.error
  const active = pending?.engine === engine
  const action: Change = target === 'system' ? { kind: 'system' }
    : target === 'latest' ? { kind: 'install' }
    : custom ? { kind: 'install', version }
    : { kind: 'activate', version: target }

  useEffect(() => {
    let current = true
    setFailed(false)
    void window.api.cliVersions?.list(engine).then(info => {
      if (!current) return
      setData(info)
      setTarget(prev => prev === info.current || (prev === 'system' && !info.current) ? 'latest' : prev)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [engine, revision, retry])

  return <div className="tool-versions">
    {failed ? <button className="settings-action" onClick={() => setRetry(n => n + 1)}>{t('versions.retry')}</button>
      : !data ? <span role="status">{t('versions.loading')}</span>
      : <>
        <div className="cli-target">
          <select className="settings-select" aria-label={names[engine]} value={target}
            disabled={busy || !!pending} onChange={e => setTarget(e.target.value)}>
            <option value="latest">{t('versions.latest')}</option>
            <option value="custom">{t('versions.custom')}</option>
            {data.current && data.system && <option value="system">{t('versions.system')} · {data.systemVersion || data.system}</option>}
            {data.installed.filter(v => v !== data.current).map(v =>
              <option key={v} value={v}>{t('versions.managed')} · {v}</option>)}
          </select>
          {custom && <input className="settings-input" aria-label={t('versions.custom')} maxLength={23}
            placeholder="x.y.z" value={input} disabled={busy || !!pending} aria-invalid={!!input && invalid}
            onChange={e => setInput(e.target.value)} />}
          {active ? <button className="settings-action" onClick={() => void cancel()}>{t('terminal.cancel')}</button>
            : <button className="settings-action primary" disabled={busy || !!pending || invalid}
              onClick={() => void run(engine, action)}>
              {action.kind === 'install' ? t('versions.install') : t('versions.switch')}
            </button>}
        </div>
        <div className="cli-result" role="status">
          {active ? t(`versions.${pending.stage}`, pending.stage === 'downloading'
            ? { size: (pending.bytes / 1048576).toFixed(1) + ' MiB' } : undefined)
            : error ? <span style={{ color: 'var(--error-text)' }}>{t(error)}</span>
            : invalid && input ? t('versions.invalid')
            : result?.engine === engine ? t('versions.done') : null}
          {!pending && data.previous && <button disabled={busy} className="cli-revert"
            onClick={() => void run(engine, { kind: 'activate', version: data.previous! })}>
            {t('versions.rollback', { version: data.previous })}
          </button>}
        </div>
      </>}
  </div>
}

const messages: Record<string, TranslationKey> = {
  cli_config: 'tools.config',
  cli_invalid: 'tools.invalid',
  cli_missing: 'cli.unavailable',
  network_unavailable: 'tools.networkError',
  environment_changed: 'tools.changedDuringCheck',
  probe_failed: 'tools.probeFailed',
  install_busy: 'versions.busy',
}

function refresh() {
  useCliVersions.setState(s => ({ revision: s.revision + 1, result: undefined }))
}

interface ToolProps {
  engine: Engine
  checking?: Engine
  setChecking: (engine?: Engine) => void
}

function Tool({ engine, checking, setChecking }: ToolProps) {
  const { t } = useI18n()
  const { revision, pending } = useCliVersions()
  const environment = useNetworkStore(s => s.environment)
  const [info, setInfo] = useState<CliInfo>()
  const [report, setReport] = useState<CliDiagnostic>()
  const [error, setError] = useState<TranslationKey>()
  const busy = !!checking || !!pending
  const local = info?.source !== 'managed'
  const custom = info?.configured || info?.source === 'invalid'
  const stale = report && (report.networkVersion !== environment.version || !!environment.stage)
  const source = !local ? t('versions.managed') : custom ? t('tools.custom') : t('tools.auto')

  useEffect(() => {
    let current = true
    setError(undefined)
    setReport(undefined)
    setInfo(undefined)
    void window.api.cli.getInfo(engine).then(data => {
      if (current) setInfo(data)
    }).catch(() => { if (current) setError('tools.config') })
    return () => { current = false }
  }, [engine, revision])

  const action = async (kind: 'choose' | 'reset' | 'check') => {
    setChecking(engine)
    setReport(undefined)
    setError(undefined)
    try {
      if (kind === 'check') {
        const result = await window.api.cli.diagnose(engine)
        if (result.path === info?.path) setReport(result)
        else refresh()
      } else if (await window.api.cli.choose(engine, kind === 'reset')) {
        refresh()
      }
    } catch (e) {
      setError(messages[String(e)] || 'tools.probeFailed')
    } finally { setChecking(undefined) }
  }

  return <section className="cli-version" data-testid={'versions-' + engine}>
    <header>
      <strong>{names[engine]}</strong>
      <span>{info ? source + ' · ' + (info.installed ? report?.version || info.version || t('tools.versionUnknown')
        : t('tools.missing')) : !error && t('versions.loading')}</span>
    </header>
    {info && <>
      <code dir="ltr" className="tool-path">{info.path || info.configured || t('tools.pickHint', { name: engine })}</code>
      {!local && <p>{t('tools.managedHint')}</p>}
      {!local && info.configured && <code className="tool-path">{info.configured}</code>}
      <div className="cli-target">
        <button className="settings-action" data-testid={'choose-' + engine} disabled={busy}
          onClick={() => void action('choose')}>{t('tools.choose')}</button>
        {custom && <button className="settings-action" disabled={busy}
          onClick={() => void action('reset')}>{t('tools.reset')}</button>}
        {info.installed && <button className="settings-action" data-testid={'check-' + engine}
          disabled={busy || !!environment.stage} onClick={() => void action('check')}>{t('tools.check')}</button>}
      </div>
      {report && <p className="tool-report" role="status" data-testid={'report-' + engine}>
        {stale ? t('tools.changedDuringCheck')
          : [t(report.loggedIn == null ? 'tools.unknown' : report.loggedIn ? 'tools.in' : 'tools.out'),
            t(report.proxied ? 'tools.proxy' : 'tools.system'), report.timeZone || t('region.system')].join(' · ')}
      </p>}
      {!stale && report?.loggedIn === false && <p>{t('tools.login', { command: engine === 'codex' ? 'codex login' : 'claude auth login' })}</p>}
    </>}
    {checking === engine && <p role="status">{t('tools.checking')}</p>}
    {error && <p role="alert" className="node-error">{t(error, { name: engine })}</p>}
    {window.api.cliVersions && <VersionPicker engine={engine} busy={!!checking} />}
  </section>
}

export function CliVersions({ onRegion }: { onRegion?: () => void }) {
  const { t } = useI18n()
  const [checking, setChecking] = useState<Engine>()
  const pending = useCliVersions(s => s.pending)
  const env = useNetworkStore(s => s.environment)
  const zone = 'timeZone' in env.regional ? env.regional.timeZone : t('region.system')
  const route = env.stage ? t('network.loading') : env.error ? t('tools.networkError')
    : env.enabled ? env.appProxy?.actualIp || t('network.loading') : t('tools.system')
  return <>
    <div className="tools-summary">
      <div>
        <strong>{t('tools.environment')}</strong>
        <p>{route} · {zone}</p>
      </div>
      {onRegion && <button className="settings-action" onClick={onRegion}>{t('net.region')}</button>}
      <button className="settings-action" disabled={!!checking || !!pending} onClick={refresh}>{t('versions.retry')}</button>
    </div>
    {(['codex', 'claude'] as const).map(engine =>
      <Tool key={engine} engine={engine} checking={checking} setChecking={setChecking} />)}
    <p className="cli-explainer">{t('tools.hint')}</p>
    {window.api.cliVersions && <p className="cli-explainer">{t('versions.source')}</p>}
  </>
}
