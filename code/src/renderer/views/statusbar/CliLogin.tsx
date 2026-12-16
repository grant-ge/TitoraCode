import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import type { Engine } from '../../../shared/terminal'

type Login = NonNullable<typeof window.api.login>
const names = { claude: 'Claude Code', codex: 'Codex' }
type Result = { engine: Engine; error?: string }

export function CliLogin({ login, onLaunch }: {
  login: Login
  onLaunch: (engine: Engine) => Promise<void>
}) {
  const { t } = useI18n()
  const root = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const current = useRef<string | undefined>(undefined)
  const [pending, setPending] = useState<Engine>()
  const [result, setResult] = useState<Result>()

  useEffect(() => () => {
    const id = current.current
    current.current = undefined
    if (id) void login.cancel(id).catch(() => {})
  }, [login])

  useEffect(() => {
    if (!open) return
    const outside = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false)
    }
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('mousedown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  const start = async (engine: Engine) => {
    if (current.current) return
    const id = crypto.randomUUID()
    current.current = id
    setResult(undefined)
    setPending(engine)
    const response = await login.start(id, engine)
    if (current.current !== id) return
    current.current = undefined
    setPending(undefined)
    setResult({ engine, error: response.success ? undefined : response.error })
    setOpen(true)
  }

  return <div ref={root}>
    <button type="button" data-testid="cli-login" aria-expanded={open}
      style={{ fontSize: 11, color: pending ? 'var(--accent)' : 'var(--text-secondary)', cursor: 'pointer', whiteSpace: 'nowrap' }}
      onClick={() => setOpen(!open)}>{t('login.title')}{pending && '…'}</button>
    {open && <section aria-label={t('login.heading')} className="node-popover node-menu"
      style={{ bottom: 30, right: 10 }} data-testid="cli-login-panel">
      <div className="node-head">
        <strong>{t('login.heading')}</strong>
        <button onClick={() => setOpen(false)} aria-label={t('login.close')}>×</button>
      </div>
      {pending ? <>
        <p role="status">{t('login.pending', { name: names[pending] })}</p>
        <button className="settings-action" data-testid="cancel-login" onClick={() => {
          if (current.current) void login.cancel(current.current).catch(() => {})
        }}>{t('login.cancel')}</button>
      </> : result && !result.error ? <>
        <p role="status" data-testid="login-success">{t('login.success', { name: names[result.engine] })}</p>
        <button className="settings-action primary" onClick={() => {
          setOpen(false)
          setResult(undefined)
          void onLaunch(result.engine)
        }}>{t('login.launch', { name: names[result.engine] })}</button>
        <button className="settings-action" onClick={() => setResult(undefined)}>{t('login.heading')}</button>
      </> : <>
        <p>{t('login.hint')}</p>
        {result?.error && <p role="alert" className="node-error">{result.error}</p>}
        <div className="node-tools">
          {(['claude', 'codex'] as const).map(engine => <button key={engine} className="settings-action"
            data-testid={'login-' + engine} onClick={() => void start(engine)}>{names[engine]}</button>)}
        </div>
      </>}
    </section>}
  </div>
}
