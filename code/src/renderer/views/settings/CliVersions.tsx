import { useEffect, useState } from 'react'
import type { Engine } from '../../../shared/terminal'
import type { Change, Inventory } from '../../tauri/versions'
import { useCliVersions } from '../../stores/cliVersions'
import { useI18n } from '../../i18n'

const names = { claude: 'Claude Code', codex: 'Codex' }
const stable = /^(?:0|[1-9]\d{0,6})(?:\.(?:0|[1-9]\d{0,6})){2}$/

function Tool({ engine }: { engine: Engine }) {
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

  return <section className="cli-version" data-testid={'versions-' + engine}>
    <header>
      <strong>{names[engine]}</strong>
      {data && <span title={data.current ? undefined : data.system || undefined}>
        {data.current ? t('versions.managed') + ' · ' + data.current
          : data.system ? t('versions.system') + ' · ' + (data.systemVersion || data.system)
          : t('cli.missing')}
      </span>}
    </header>
    {failed ? <button className="settings-action" onClick={() => setRetry(n => n + 1)}>{t('versions.retry')}</button>
      : !data ? <span role="status">{t('versions.loading')}</span>
      : <>
        <div className="cli-target">
          <select className="settings-select" aria-label={names[engine]} value={target}
            disabled={!!pending} onChange={e => setTarget(e.target.value)}>
            <option value="latest">{t('versions.latest')}</option>
            <option value="custom">{t('versions.custom')}</option>
            {data.current && data.system && <option value="system">{t('versions.system')} · {data.systemVersion || data.system}</option>}
            {data.installed.filter(v => v !== data.current).map(v =>
              <option key={v} value={v}>{t('versions.managed')} · {v}</option>)}
          </select>
          {custom && <input className="settings-input" aria-label={t('versions.custom')} maxLength={23}
            placeholder="x.y.z" value={input} disabled={!!pending} aria-invalid={!!input && invalid}
            onChange={e => setInput(e.target.value)} />}
          {active ? <button className="settings-action" onClick={() => void cancel()}>{t('terminal.cancel')}</button>
            : <button className="settings-action primary" disabled={!!pending || invalid}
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
          {!pending && data.previous && <button className="cli-revert"
            onClick={() => void run(engine, { kind: 'activate', version: data.previous! })}>
            {t('versions.rollback', { version: data.previous })}
          </button>}
        </div>
      </>}
  </section>
}

export function CliVersions() {
  const { t } = useI18n()
  return <>
    <p className="cli-explainer">{t(window.api.login ? 'cli.guide' : 'versions.hint')}</p>
    <Tool engine="claude" />
    <Tool engine="codex" />
    <p className="cli-explainer">{t('versions.source')}</p>
  </>
}
