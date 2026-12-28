import { useState } from 'react'
import { useCliLaunch } from '../../components/CliSource'
import { CliLogin } from './CliLogin'
import { useI18n } from '../../i18n'
import type { Engine } from '../../../shared/terminal'

const engines: Engine[] = ['claude', 'codex']
const style = {
  fontSize: 12, border: 'none', padding: '2px 5px', whiteSpace: 'nowrap',
  color: 'var(--text-secondary)', cursor: 'pointer', background: 'transparent',
} as const

export function WorkspaceActions({ onLaunch, onHistory }: {
  onLaunch: (engine: Engine) => Promise<void>
  onHistory: () => void
}) {
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)

  return <>
    {engines.map(engine => <LaunchButton key={engine} engine={engine} busy={busy} onLaunch={async () => {
      setBusy(true)
      try { await onLaunch(engine) } finally { setBusy(false) }
    }} />)}
    {window.api.login && <CliLogin login={window.api.login} onLaunch={onLaunch} />}
    <button style={style} data-testid="show-history" onClick={onHistory}
      title={t('history.title') + ' (⌘⇧H)'}>{t('history.title')}</button>
  </>
}

function LaunchButton({ engine, busy, onLaunch }: { engine: Engine; busy: boolean; onLaunch: () => Promise<void> }) {
  const { source, label, title, probe } = useCliLaunch(engine)
  return <button style={style} disabled={busy} data-testid={'launch-' + engine}
    title={title} onMouseEnter={probe} onClick={() => void onLaunch()}>
    <span style={{ color: 'var(--accent)' }}>› </span>{engine === 'claude' ? 'Claude Code' : 'Codex'}
    <span className="cli-origin" data-source={source}>{label}</span>
  </button>
}
