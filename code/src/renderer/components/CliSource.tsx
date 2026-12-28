import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import type { CliInfo, Engine, TerminalSession } from '../../shared/terminal'
import { useI18n } from '../i18n'
import { useCliVersions } from '../stores/cliVersions'

type Tools = Partial<Record<Engine, CliInfo | null>>
const Sources = createContext<{ tools: Tools; probe: (engine: Engine) => void }>({ tools: {}, probe: () => {} })

// Launch buttons and Chat share one lookup. A path check never starts a CLI.
// Version probes remain on demand, and cannot overwrite a more recent selection.
export function CliSources({ children }: { children: ReactNode }) {
  const revision = useCliVersions(state => state.revision)
  const [tools, setTools] = useState<Tools>({})
  const generation = useRef(0)
  const probing = useRef(new Set<Engine>())

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      const token = ++generation.current
      for (const engine of ['claude', 'codex'] as const) {
        void window.api.cli.getInfo(engine, false).catch(() => null).then(info => {
          if (token === generation.current) setTools(prev => ({ ...prev, [engine]: info }))
        })
      }
    }
    const focus = () => {
      clearTimeout(timer)
      timer = setTimeout(refresh, 200)
    }
    setTools({})
    refresh()
    window.addEventListener('focus', focus)
    return () => {
      generation.current++
      clearTimeout(timer)
      window.removeEventListener('focus', focus)
    }
  }, [revision])

  const probe = (engine: Engine) => {
    if (tools[engine]?.version || probing.current.has(engine)) return
    const token = generation.current
    probing.current.add(engine)
    void window.api.cli.getInfo(engine).then(info => {
      if (token === generation.current) setTools(prev => ({ ...prev, [engine]: info }))
    }).catch(() => {}).finally(() => { probing.current.delete(engine) })
  }
  return <Sources.Provider value={{ tools, probe }}>{children}</Sources.Provider>
}

export function useCliLaunch(engine: Engine) {
  const { t } = useI18n()
  const { tools, probe } = useContext(Sources)
  const info = tools[engine]
  const source = info === undefined ? 'pending' : !info || info.source === 'invalid' ? 'unknown'
    : !info.installed ? 'missing' : info.source === 'managed' ? 'managed' : 'local'
  const label = t(`cli.${source}`)
  const title = [t('cli.next', { source: label }), info?.version, info?.path || info?.configured,
    source === 'unknown' ? t('cli.checkFailed') : source === 'missing' ? t('cli.unavailable') : null].filter(Boolean).join('\n')
  return { source, label, title, probe: () => probe(engine) }
}

export function NextCli({ engine, chat = false }: { engine: Engine; chat?: boolean }) {
  const { t } = useI18n()
  const { source, title, label } = useCliLaunch(engine)
  return <span className="cli-origin" data-source={source} title={title}>
    {chat ? t('cli.nextTurn', { source: label }) : label}
  </span>
}

export function SessionCli({ cli }: { cli: NonNullable<TerminalSession['cli']> }) {
  const { t } = useI18n()
  const label = t(`cli.${cli.source}`)
  return <span className="cli-origin" data-source={cli.source}
    title={t('cli.started', { source: label }) + '\n' + cli.path}>{label}</span>
}
