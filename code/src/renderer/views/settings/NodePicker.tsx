import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NodeCatalog, NodeChoice, NodeDelay, NodeGroup } from '../../../shared/network'
import { useI18n, type TranslationKey } from '../../i18n'
import { fastestMatch, matchesNode, rankNodes } from './nodeSelection'
import './nodes.css'

interface PickerProps {
  immediate?: boolean
  choice: NodeChoice
  onChange: (choice: NodeChoice) => void
  onMeasuring: (active: boolean) => void
  disabled: boolean
}

// Display only. An automatic pick always measures again. Retain at most one
// sample per group, scoped to a subscription revision and its upstream relay.
const measured: Partial<Record<NodeGroup, { key: string; results: NodeDelay[] }>> = {}

export function NodePicker(props: PickerProps) {
  const { choice, disabled } = props
  const { t } = useI18n()
  const [catalog, setCatalog] = useState<NodeCatalog>()
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [tab, setTab] = useState<NodeGroup>('nodes')
  useEffect(() => {
    let current = true
    setFailed(false)
    window.api.nodes.get(choice.id).then(value => {
      if (!current) return
      setCatalog(value)
      setTab(value.nodes.length && (!value.relay.length || choice.relay) ? 'nodes' : 'relay')
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [choice.id, attempt])
  if (failed) return <div className="node-tools">
    <p className="node-error" role="alert">{t('nodes.invalid')}</p>
    <button className="settings-action" disabled={disabled} onClick={() => setAttempt(n => n + 1)}>{t('nodes.retry')}</button>
  </div>
  if (!catalog || catalog.id !== choice.id) return <p>{t('network.loading')}</p>
  const scope = JSON.stringify([catalog.id, tab, tab === 'nodes' ? choice.relay : null])
  return <section className="node-picker">
    <div className="node-tabs">
      {(['nodes', 'relay'] as const).filter(key => catalog[key].length).map(key =>
        <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)} disabled={disabled}>
          {t(key === 'nodes' ? 'nodes.list' : 'nodes.relay')} <span>{catalog[key].length}</span>
        </button>)}
      <strong title={choice[tab]}>{props.immediate ? t('nodes.quick') : choice[tab] || t('nodes.pick')}</strong>
    </div>
    <NodeList key={scope} {...props} scope={scope} catalog={catalog} group={tab} />
  </section>
}

function NodeList({ catalog, group, scope, choice, immediate, disabled, onChange, onMeasuring }: PickerProps & {
  catalog: NodeCatalog; group: NodeGroup; scope: string
}) {
  const { t } = useI18n()
  const names = catalog[group]
  const [results, setResults] = useState(() => measured[group]?.key === scope ? measured[group]?.results : undefined)
  const [query, setQuery] = useState('')
  const [onlyAvailable, setOnlyAvailable] = useState(false)
  const [testing, setTesting] = useState(false)
  const [completed, setCompleted] = useState(0)
  const [notice, setNotice] = useState<TranslationKey>()
  const job = useRef<string | null>(null)
  const needsRelay = group === 'nodes' && catalog.relay.length > 0 && !choice.relay
  const available = useMemo(() => results?.filter(row => row.delay !== null).length ?? 0, [results])
  const rows = useMemo(() => {
    const items = results ?? names.map(name => ({ name, delay: undefined }))
    return items.filter(row => (!onlyAvailable || row.delay !== null) && matchesNode(row.name, query))
  }, [names, results, onlyAvailable, query])

  const cancel = useCallback(() => {
    const id = job.current
    if (!id) return
    job.current = null
    onMeasuring(false)
    void window.api.nodes.cancel(id)
  }, [onMeasuring])
  const select = useCallback((name: string) => {
    cancel()
    setTesting(false)
    setNotice(undefined)
    onChange({ ...choice, [group]: name })
  }, [cancel, choice, group, onChange])
  // Invalidate before a late response can switch routes after close, tab
  // changes, a manual choice or a concurrent native transition.
  useLayoutEffect(() => {
    setTesting(false)
    setNotice(undefined)
    return cancel
  }, [cancel, disabled, choice[group]])

  const measure = async (auto: boolean) => {
    if (job.current || disabled || needsRelay) return
    const id = job.current = crypto.randomUUID()
    setNotice(undefined)
    setCompleted(0)
    setTesting(true)
    onMeasuring(true)
    let last = 0
    const step = Math.ceil(names.length / 100)
    try {
      const values = await window.api.nodes.measure(id, catalog.id, group, choice.relay, count => {
        if (id === job.current && (count === names.length || count - last >= step)) {
          last = count
          setCompleted(count)
        }
      })
      if (id !== job.current) return
      const ranked = rankNodes(names, values, choice[group])
      measured[group] = { key: scope, results: ranked }
      setResults(ranked)
      if (!ranked.some(row => row.delay !== null)) {
        setOnlyAvailable(false)
        return
      }
      if (!auto) return
      const best = fastestMatch(ranked, query)
      if (!best) setNotice('nodes.noMatch')
      else if (best.name === choice[group]) setNotice('nodes.fastest')
      else onChange({ ...choice, [group]: best.name })
    } catch (error) {
      if (id === job.current) setNotice(error === 'network_busy' ? 'nodes.busy' : 'nodes.testError')
    } finally {
      if (id === job.current) {
        job.current = null
        setTesting(false)
        onMeasuring(false)
      }
    }
  }
  return <>
    <div className="node-tools">
      <label>
        <svg width="14" height="14" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
          <circle cx="8" cy="8" r="5.6" /><path d="M12.2 12.2 18 18" />
        </svg>
        <input type="search" value={query} disabled={testing} onChange={e => { setQuery(e.target.value); setNotice(undefined) }}
          placeholder={t('nodes.search')} aria-label={t('nodes.search')} />
      </label>
      {testing ? <>
        <span role="status" className="node-progress">{t('nodes.testing')} {completed}/{names.length}</span>
        <button className="settings-action" onClick={() => { cancel(); setTesting(false) }}>{t('network.cancel')}</button>
      </> : <>
        <button className="settings-action" onClick={() => void measure(false)} disabled={disabled || needsRelay}
          title={t('nodes.testHint')}>{t(results ? 'nodes.testAgain' : 'nodes.measure')}</button>
        <button className="settings-action" onClick={() => void measure(true)} data-testid="node-auto"
          disabled={disabled || needsRelay || !rows.length} title={t('nodes.autoHint')}>{t(immediate ? 'nodes.switchFast' : 'nodes.auto')}</button>
      </>}
    </div>
    {needsRelay && <p className="network-region-hint">{t('nodes.chooseRelay')}</p>}
    {results && !testing && <div className="node-summary">
      <span role="status">{t('nodes.lastTest')} · {t('nodes.available', { count: String(available), total: String(names.length) })}</span>
      <label><input type="checkbox" checked={onlyAvailable} disabled={!available}
        onChange={e => setOnlyAvailable(e.target.checked)} />{t('nodes.onlyAvailable')}</label>
    </div>}
    {notice === 'nodes.fastest' ? <p className="node-best" role="status">{t(notice)}</p>
      : notice || (results && !available && !testing)
        ? <p className="node-error" role="alert">{t(notice ?? 'nodes.noAvailable')}</p> : null}
    <NodeRows rows={rows} selected={choice[group]} testing={testing} disabled={disabled} select={select} />
  </>
}

// Progress updates must not reconcile a list of up to 2,048 buttons.
const NodeRows = memo(function NodeRows({ rows, selected, testing, disabled, select }: {
  rows: { name: string; delay?: number | null }[]
  selected?: string
  testing: boolean
  disabled: boolean
  select: (name: string) => void
}) {
  const { t } = useI18n()
  return <div className="node-list" aria-busy={testing}>
    {!rows.length && <p>{t('nodes.empty')}</p>}
    {rows.map(({ name, delay }) => <button className="node-row" key={name} title={name}
      aria-pressed={selected === name} disabled={disabled} onClick={() => select(name)}>
      <span className="node-check" aria-hidden="true" />
      <span className="node-name" dir="auto">{name}</span>
      <span className="node-time" data-result={delay === null ? 'failed' : delay != null ? 'ok' : ''}>
        {testing ? '…' : delay === null ? t('nodes.timeout') : delay != null ? delay + ' ms' : '—'}
      </span>
    </button>)}
  </div>
})
