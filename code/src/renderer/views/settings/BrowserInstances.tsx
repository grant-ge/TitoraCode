import { useEffect, useState } from 'react'
import type { BrowserProfile } from '../../../shared/browser'
import type { ProfileSummary } from '../../../shared/network'
import regions from '../../../shared/regions.json'
import { ConfirmDialog } from '../../components/Modal'
import { useI18n } from '../../i18n'
import { loadProfiles, saveProfiles } from './browserProfiles'
import { RegionSelect } from './RegionSelect'

export function BrowserInstances() {
  const { t } = useI18n()
  const browser = window.api.browser!
  const [items, setItems] = useState(loadProfiles)
  const [networks, setNetworks] = useState<ProfileSummary[]>([])
  const [running, setRunning] = useState<string[]>([])
  const [draft, edit] = useState<BrowserProfile>()
  const [confirm, setConfirm] = useState<{ item: BrowserProfile; action: 'stop' | 'remove' }>()
  const [nodes, setNodes] = useState<string[]>()
  const [message, feedback] = useState('')
  const [busy, setBusy] = useState(false)
  const selected = draft?.network
  const refresh = () => browser.instances().then(setRunning).catch(() => feedback(t('browser.unavailable')))

  useEffect(() => {
    void refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [browser])

  useEffect(() => {
    let active = true
    window.api.network.profiles().then(list => {
      if (active) setNetworks(list.items)
    }).catch(error => { if (active) feedback(error.message) })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!selected) return
    let active = true
    setNodes(undefined)
    void window.api.network.profile(selected).then(async profile => {
      if (!profile) throw new Error(t('profiles.stale'))
      const list = profile.choice ? (await window.api.nodes.get(profile.choice.id)).nodes : []
      if (active) setNodes(list)
    }).catch(error => { if (active) feedback(error.message || t('profiles.stale')) })
    return () => { active = false }
  }, [selected])

  const save = (next: BrowserProfile[]) => {
    try {
      setItems(saveProfiles(next))
      edit(undefined)
      feedback('')
      return true
    } catch {
      feedback(t('browser.storage'))
      return false
    }
  }
  if (!items) return <p role="alert">{t('browser.storage')}</p>
  const perform = async (p: BrowserProfile, action: 'open' | 'window' | 'stop' | 'remove') => {
    if (busy) return
    feedback('')
    setBusy(true)
    try {
      if (action === 'remove') {
        await browser.remove(p.id)
        save(items.filter(item => item.id !== p.id))
      } else if (action === 'stop') await browser.stop(p.id)
      else {
        const result = await (action === 'window' ? browser.newWindow(p) : browser.show(p))
        if (result.error) feedback(result.error)
      }
    } catch { feedback(t('browser.actionError')) }
    finally { setConfirm(undefined); await refresh(); setBusy(false) }
  }
  const networkName = (p: BrowserProfile) => p.network
    ? networks.find(n => n.key.id === p.network)?.name ?? t('browser.missing')
    : t('browser.system')
  const regionName = (id: string) => id === 'exit' ? t('region.exit') : regions.find(r => r.id === id)?.timeZone ?? t('region.system')
  const missing = !!selected && !networks.some(n => n.key.id === selected)
  const missingNode = !!draft?.node && !nodes?.includes(draft.node)

  return <>
    <h4>{t('browser.instances')}</h4>
    <p>{t('browser.isolation')}</p>
    {!draft && items.map(item => {
      const active = running.includes(item.id)
      return <div className="browser-card" key={item.id}>
        <div className="browser-actions">
          <strong>{item.name}</strong>
          {active && <small data-state="current">{t('browser.running')}</small>}
        </div>
        <p>{[networkName(item), item.node, regionName(item.region)].filter(Boolean).join(' · ')}</p>
        <div className="browser-actions">
          <button className="settings-action primary" data-testid="instance-open" disabled={busy}
            onClick={() => void perform(item, 'open')}>{active ? t('browser.show') : t('browser.start')}</button>
          {active ? <>
            <button className="settings-action" disabled={busy} onClick={() => void perform(item, 'window')}>{t('browser.window')}</button>
            <button className="settings-action" disabled={busy} onClick={() => setConfirm({ item, action: 'stop' })}>{t('browser.stop')}</button>
          </> : <>
            <button className="settings-action" disabled={busy} onClick={() => { feedback(''); edit(item) }}>{t('browser.edit')}</button>
            <button className="settings-action" disabled={busy} onClick={() => setConfirm({ item, action: 'remove' })}>{t('browser.delete')}</button>
          </>}
        </div>
      </div>
    })}
    {draft ? <form className="browser-card" onSubmit={event => {
      event.preventDefault()
      const name = draft.name.trim()
      if (items.some(item => item.id !== draft.id && item.name.toLowerCase() === name.toLowerCase())) {
        feedback(t('profiles.duplicate'))
        return
      }
      const next = { ...draft, name }
      save(items.some(item => item.id === next.id) ? items.map(item => item.id === next.id ? next : item) : [...items, next])
    }}>
      <label>{t('browser.name')}
        <input className="settings-input" data-testid="instance-name" autoFocus maxLength={40} required value={draft.name}
          onChange={event => edit({ ...draft, name: event.target.value })} />
      </label>
      <label>{t('browser.route')}
        <select className="settings-select" data-testid="instance-route" value={selected || ''}
          onChange={event => {
            const network = event.target.value || undefined
            feedback('')
            setNodes(undefined)
            edit({ ...draft, network, node: undefined, region: network ? 'exit' : 'auto' })
          }}>
          <option value="">{t('browser.system')}</option>
          {missing && <option disabled value={selected}>{t('browser.missing')}</option>}
          {networks.map(n => <option key={n.key.id} value={n.key.id}>{n.name}</option>)}
        </select>
      </label>
      {selected && (!!nodes?.length || missingNode) && <label>{t('browser.node')}
        <select className="settings-select" data-testid="instance-node" value={draft.node || ''}
          onChange={event => edit({ ...draft, node: event.target.value || undefined })}>
          <option value="">{t('browser.savedNode')}</option>
          {missingNode && <option disabled value={draft.node}>{t('nodes.missing')}</option>}
          {nodes?.map(node => <option key={node} value={node}>{node}</option>)}
        </select>
      </label>}
      <label>{t('settings.proxyRegion')}
        <RegionSelect value={draft.region} exit={!!selected} change={region => edit({ ...draft, region })} />
      </label>
      <p>{selected ? t('browser.routeHint') : t('browser.systemHint')}</p>
      <div className="browser-actions">
        <button className="settings-action primary" data-testid="instance-save" type="submit"
          disabled={!draft.name.trim() || missing || missingNode || (!!selected && !nodes)}>{t('browser.save')}</button>
        <button type="button" className="settings-action" onClick={() => { edit(undefined); feedback('') }}>{t('network.cancel')}</button>
      </div>
    </form> : <button disabled={busy || items.length >= 64} className="settings-action" data-testid="instance-create"
      onClick={() => { feedback(''); edit({ id: crypto.randomUUID(), name: '', region: 'auto' }) }}>{t('browser.add')}</button>}
    {busy && <p role="status">{t('browser.working')}</p>}
    {message && <p role="alert">{message}</p>}
    {confirm && <ConfirmDialog title={confirm.item.name} onClose={() => setConfirm(undefined)} pending={busy}
      confirm={confirm.action === 'stop' ? t('browser.stop') : t('browser.delete')}
      onConfirm={() => void perform(confirm.item, confirm.action)}>
      <p>{confirm.action === 'stop' ? t('browser.confirmStop') : t('browser.confirmDelete')}</p>
    </ConfirmDialog>}
  </>
}
