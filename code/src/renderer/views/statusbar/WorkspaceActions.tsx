import { useEffect, useRef, useState } from 'react'
import { useCliVersions } from '../../stores/cliVersions'
import { CliLogin } from './CliLogin'
import { useI18n } from '../../i18n'
import type { Engine } from '../../../shared/terminal'

type Info = Awaited<ReturnType<typeof window.api.cli.getInfo>>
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
  const [tools, setTools] = useState<Partial<Record<Engine, Info>>>({})
  const revision = useCliVersions(state => state.revision)
  const probing = useRef(new Set<Engine>())
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let current = true
    for (const engine of engines) {
      void window.api.cli.getInfo(engine, false).then(info => {
        if (current) setTools(prev => ({ ...prev, [engine]: info }))
      }).catch(() => {})
    }
    return () => { current = false }
  }, [revision])

  return <>
    {engines.map(engine => {
      const tool = tools[engine]
      const name = engine === 'claude' ? 'Claude Code' : 'Codex'
      return <button key={engine} style={style} disabled={busy} data-testid={'launch-' + engine}
        title={tool?.installed ? [tool.version, tool.path].filter(Boolean).join(' · ') : t(tool && window.api.cliVersions ? 'cli.install' : 'cli.launch')}
        onMouseEnter={() => {
          if (tool?.version || probing.current.has(engine)) return
          probing.current.add(engine)
          void window.api.cli.getInfo(engine).then(info =>
            setTools(prev => revision === useCliVersions.getState().revision ? { ...prev, [engine]: info } : prev)).catch(() => {})
            .finally(() => { probing.current.delete(engine) })
        }}
        onClick={async () => {
          setBusy(true)
          try { await onLaunch(engine) } finally { setBusy(false) }
        }}>
        <span style={{ color: 'var(--accent)' }}>› </span>{name}
        {tool && !tool.installed && ' · ' + t(window.api.cliVersions ? 'cli.install' : 'cli.missing')}
      </button>
    })}
    {window.api.login && <CliLogin login={window.api.login} onLaunch={onLaunch} />}
    <button style={style} data-testid="show-history" onClick={onHistory}
      title={t('history.title') + ' (⌘⇧H)'}>{t('history.title')}</button>
  </>
}
