import { useEffect, useRef, useState } from 'react'
import { isSubscription, type NetworkProfile, type ProfileList } from '../../../shared/network'
import { useI18n } from '../../i18n'
import { useNetworkStore } from '../../stores/network'

const empty = (): NetworkProfile => ({ name: '', proxyUrl: '', tunnelUrl: '', region: 'auto', exitIp: '' })
type Action = 'save' | 'enable' | 'stop' | 'remove'
type Confirmation = { type: Action } | { type: 'discard'; target: string }

export function useProfileEditor(enabled: boolean) {
  const { t } = useI18n()
  const environment = useNetworkStore(s => s.environment)
  const [list, setList] = useState<ProfileList>({ items: [], selected: null })
  const [draft, setDraft] = useState<NetworkProfile>()
  const [original, setOriginal] = useState<NetworkProfile>()
  const dirty = !!draft && !!original && (draft.name !== original.name ||
    draft.proxyUrl !== original.proxyUrl || draft.tunnelUrl !== original.tunnelUrl ||
    draft.exitIp !== original.exitIp || draft.region !== original.region ||
    draft.choice?.id !== original.choice?.id || draft.choice?.nodes !== original.choice?.nodes ||
    draft.choice?.relay !== original.choice?.relay)
  const [feedback, setFeedback] = useState('')
  const [working, setWorking] = useState(false)
  const [loading, setLoading] = useState(false)
  const [measuring, setMeasuring] = useState(false)
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const sequence = useRef(0)
  const job = useRef<string | null>(null)
  const connected = environment.phase === 'on'
  const busy = environment.phase === 'connecting' || environment.phase === 'stopping'
  const active = connected && !!draft?.key && draft.key.id === list.selected
  const locked = busy || working || !!confirmation
  const blocked = locked || loading || measuring

  // An empty string denotes a new local draft. An omitted ID opens the
  // default. Only the editor explicitly requests a profile containing URLs.
  const open = async (id?: string, message = '') => {
    const request = ++sequence.current
    setWorking(true)
    setFeedback('')
    setConfirmation(undefined)
    try {
      const profiles = await window.api.network.profiles()
      if (sequence.current !== request) return
      const target = id ?? profiles.selected
      const profile = target ? await window.api.network.profile(target) : null
      if (sequence.current !== request) return
      setList(profiles)
      const initial = profile ?? empty()
      setOriginal(initial)
      setDraft(initial)
      setFeedback(message)
    } catch (error) {
      if (sequence.current === request) setFeedback(error instanceof Error ? error.message : t('nodes.storage'))
    } finally {
      if (sequence.current === request) setWorking(false)
    }
  }

  useEffect(() => {
    if (!enabled) return
    void open()
    return () => {
      sequence.current++
      if (job.current) void window.api.nodes.cancel(job.current)
      job.current = null
    }
  }, [enabled])

  const select = (target: string) => {
    if (blocked) return
    if (dirty) setConfirmation({ type: 'discard', target })
    else void open(target)
  }

  const update = (patch: Partial<NetworkProfile>) => {
    setConfirmation(undefined)
    setFeedback('')
    setDraft(current => current && { ...current, ...patch })
  }
  let subscription = true
  try { subscription = isSubscription(draft?.proxyUrl ?? '') } catch { /* allow edits */ }
  const needsImport = subscription || !!draft?.tunnelUrl.trim()
  const ready = !!draft?.proxyUrl.trim() && (!subscription || !!draft.choice?.nodes) &&
    (!draft.tunnelUrl.trim() || !!draft.choice?.relay)

  const refresh = async () => {
    if (job.current) {
      void window.api.nodes.cancel(job.current)
      job.current = null
      setLoading(false)
      return
    }
    if (!draft || blocked) return
    const { choice } = draft
    const id = job.current = crypto.randomUUID()
    setLoading(true)
    setFeedback('')
    try {
      const catalog = await window.api.nodes.import(id, draft)
      if (job.current !== id) return
      const keep = (names: string[], previous?: string) => choice ? names.find(name => name === previous) : names[0]
      const nodes = keep(catalog.nodes, choice?.nodes)
      const relay = keep(catalog.relay, choice?.relay)
      update({ choice: { id: catalog.id, nodes, relay } })
      if ((catalog.nodes.length && !nodes) || (catalog.relay.length && !relay)) setFeedback(t('nodes.missing'))
      else if (choice) setFeedback(t('nodes.updated'))
    } catch (error) {
      if (job.current === id) setFeedback(t(error === 'network_busy' ? 'nodes.busy' : 'nodes.invalid'))
    } finally {
      if (job.current === id) {
        job.current = null
        setLoading(false)
      }
    }
  }

  const apply = async (action: Action, confirmed = false) => {
    if (!draft || working || busy || loading || measuring) return
    const request = ++sequence.current
    setWorking(true)
    setFeedback('')
    setConfirmation(undefined)
    try {
      const changesRoute = action === 'stop' || action === 'enable'
      if (!confirmed && (action === 'remove' || (changesRoute && await window.api.browser?.hasWindows()))) {
        if (request === sequence.current) setConfirmation({ type: action })
        return
      }
      if (request !== sequence.current) return
      const api = window.api.network
      const result = action === 'save' ? await api.save(draft)
        : action === 'stop' ? await api.stop()
          : action === 'remove' ? await api.remove(draft.key!) : await api.enable(draft)
      if (request !== sequence.current) return
      if (!result.success) setFeedback(result.error || t('network.error'))
      else if (action === 'remove') await open(undefined, t('profiles.deleted'))
      else if (action !== 'stop') await open(result.key?.id, action === 'save'
        ? t(connected ? 'profiles.savedInactive' : 'network.saved') : '')
      return result.success
    } catch {
      if (request === sequence.current) setFeedback(t('network.error'))
    } finally {
      if (request === sequence.current) setWorking(false)
    }
  }

  const confirm = () => {
    if (!confirmation) return
    if (confirmation.type === 'discard') void open(confirmation.target)
    else void apply(confirmation.type, true)
  }
  return {
    dirty, environment, draft, list, connected, active, busy, locked, blocked, loading, measuring, working,
    setMeasuring, feedback, confirmation, confirm, cancel: () => setConfirmation(undefined),
    open, select, update, needsImport, ready, refresh, apply,
  }
}
