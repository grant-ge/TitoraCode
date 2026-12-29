import { useEffect, useRef, useState, type MouseEvent } from 'react'
import { FilePreview } from '../preview/FilePreview'
import { ConfirmDialog, Modal } from '../../components/Modal'
import { useDismiss } from '../../components/useDismiss'
import { useI18n } from '../../i18n'
import { forgetProject, useRecentProjects } from '../../stores/projects'
import { useSettingsStore } from '../../stores/settings'
import { closeSession, recentShell, useTerminalStore, type TerminalTab } from '../../stores/terminal'
import { FileTree } from './FileTree'

export interface ProjectActions {
  onOpenProject: (cwd: string) => void
  onNewHere: (cwd: string) => void
  onSelectTerminal: (id: string) => void
  onCloseTab: (id: string) => void
  pendingCloseTabId: string | null
  onFileClick: (path: string) => void
}

type Group = 'pinned' | 'open' | 'recent'
const basename = (dir: string) => dir.split('/').pop() || dir

export function ProjectList(actions: ProjectActions) {
  const { t } = useI18n()
  const tabs = useTerminalStore(s => s.tabs)
  const pinned = useSettingsStore(s => s.pinnedProjects)
  const recent = useRecentProjects()
  const [showRecent, setShowRecent] = useState(false)
  const groups = new Map<string, TerminalTab[]>()
  for (const tab of tabs) {
    const group = groups.get(tab.cwd)
    if (group) group.push(tab)
    else groups.set(tab.cwd, [tab])
  }
  const open = [...groups.keys()].filter(path => !pinned.includes(path))
  const closed = recent.filter(path => !groups.has(path) && !pinned.includes(path))
  const names = new Set<string>()
  const duplicates = new Set<string>()
  for (const dir of [...pinned, ...open, ...closed]) {
    const name = basename(dir)
    if (names.has(name)) duplicates.add(name)
    names.add(name)
  }
  const row = (cwd: string, group: Group, index?: number) =>
    <ProjectRow key={cwd} cwd={cwd} group={group} duplicate={duplicates.has(basename(cwd))} shells={groups.get(cwd) || []} actions={actions} index={index} />

  return <div className="project-list">
    {pinned.length > 0 && <>
      <h3>{t('sidebar.pinned')}</h3>
      {pinned.map((dir, index) => row(dir, 'pinned', index))}
    </>}
    {open.length > 0 && <>
      <h3>{t('sidebar.projects')}</h3>
      {open.map(dir => row(dir, 'open'))}
    </>}
    {!open.length && !pinned.length && <p>{t('sidebar.noProjects')}</p>}
    {closed.length > 0 && <>
      <button className="recent-projects" aria-expanded={showRecent} onClick={() => setShowRecent(v => !v)}>
        <Chevron /> {t('welcome.recentProjects')} <span>{closed.length}</span>
      </button>
      {showRecent && closed.map(dir => row(dir, 'recent'))}
    </>}
  </div>
}

function Chevron() {
  return <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
    <polyline points="9 18 15 12 9 6" />
  </svg>
}

function ProjectRow({ cwd, group, shells, actions, index, duplicate }: {
  cwd: string
  group: Group
  duplicate: boolean
  shells: TerminalTab[]
  actions: ProjectActions
  index?: number
}) {
  const { t } = useI18n()
  const { pinProject, unpinProject, pinnedProjects } = useSettingsStore()
  const { tabs, activeTabId, recent } = useTerminalStore()
  const [preview, setPreview] = useState<string>()
  const [files, setFiles] = useState(false)
  const [sessions, setSessions] = useState(false)
  const [editing, setEditing] = useState<string>()
  const [menu, setMenu] = useState<{ x: number; y: number; path: string }>()
  const [closing, setClosing] = useState<string[]>()
  const pinned = group === 'pinned'
  const running = recentShell(shells, recent)
  const current = shells.some(tab => tab.id === activeTabId)
  const name = basename(cwd)
  const isMac = window.api.platform === 'darwin'
  const shortcut = index !== undefined && index < 5 ? (isMac ? '⌘⇧' : 'Ctrl+Shift+') + (index + 1) : ''
  const removeLabel = t(shells.length ? 'sidebar.closeProject' : pinned ? 'sidebar.unpin' : 'sidebar.removeRecent')
  const newLabel = t('sidebar.newHere')
  const remove = () => {
    if (shells.length) setClosing(shells.map(tab => tab.id))
    else if (pinned) unpinProject(cwd)
    else forgetProject(cwd)
  }
  const openFile = (path: string) => {
    const tab = shells.find(item => item.id === activeTabId) || running || shells[0]
    if (!tab) {
      setPreview(path)
      return
    }
    if (!current) actions.onSelectTerminal(tab.id)
    actions.onFileClick(path)
  }
  const showMenu = (e: MouseEvent, path: string) => {
    e.preventDefault()
    setMenu({ x: e.clientX, y: e.clientY, path })
  }

  return <div className="project-group">
    <div className="project-row" data-testid="sidebar-project" aria-current={current ? 'page' : undefined}
      onContextMenu={event => showMenu(event, cwd)}>
      <button className="project-expand" aria-expanded={files} aria-label={t('sidebar.files') + ' · ' + name}
        onClick={() => setFiles(!files)}><Chevron /></button>
      <button className="project-name" title={shortcut ? cwd + ' · ' + shortcut : cwd}
        onClick={event => { if (event.detail <= 1) actions.onOpenProject(cwd) }}>
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6">
          <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
        </svg>
        <span>{name}{duplicate && <small dir="rtl"><bdi>{cwd.slice(0, -name.length - 1) || '/'}</bdi></small>}</span>
      </button>
      {shells.length > 0 &&
        <button className="shell-count" title={t('tab.sessions')} aria-label={t('tab.sessions') + ' · ' + name}
          aria-expanded={sessions} onClick={() => setSessions(!sessions)}>
          {running && <span className="terminal-running" />}{shells.length}
        </button>}
      <button className="project-action project-new" title={newLabel} aria-label={newLabel + ' · ' + name}
        onClick={e => { if (e.detail <= 1) actions.onNewHere(cwd) }}>+</button>
      <button className="project-action project-close" title={removeLabel} aria-label={removeLabel + ' · ' + name}
        onClick={remove}>{!shells.length && pinned ? '−' : '×'}</button>
    </div>
    {sessions && shells.map(tab => {
      const pending = actions.pendingCloseTabId === tab.id
      const rename = () => setEditing(tab.id)
      return <div className="project-session" key={tab.id}>
        {editing === tab.id ? <Rename tab={tab} done={() => setEditing(undefined)} /> :
          <button className="shell-row" aria-current={activeTabId === tab.id} title={tab.title}
            onClick={() => actions.onSelectTerminal(tab.id)} onDoubleClick={rename}
            onKeyDown={event => { if (event.key === 'F2') rename() }}>
            <span>#{tabs.indexOf(tab) + 1} {tab.title}</span>
            <small>{tab.isExited ? t('tab.exited') : tab.region === 'auto' ? t('tab.system') : tab.region.toUpperCase()}</small>
          </button>}
        <button className="project-action project-close" data-pending={pending}
          title={t(pending ? 'tab.pressAgainToClose' : 'tab.closeTab')}
          onClick={() => actions.onCloseTab(tab.id)}>{pending ? '✓' : '×'}</button>
      </div>
    })}
    {files && <FileTree rootPath={cwd} onFileClick={openFile} onNewHere={actions.onNewHere} onMenu={showMenu} />}
    {menu && <ProjectMenu x={menu.x} y={menu.y} dismiss={() => setMenu(undefined)}>
      <button onClick={() => actions.onNewHere(menu.path)}>{newLabel}</button>
      <button onClick={() => window.api.shell.openPath(menu.path)}>{t(isMac ? 'sidebar.finder' : 'sidebar.explorer')}</button>
      {menu.path === cwd && <>
        {shells.length > 0 && <button onClick={() => {
          setSessions(true)
          setEditing((running || shells[0]).id)
        }}>{t('sidebar.rename')}</button>}
        <button disabled={!pinned && pinnedProjects.length >= 10}
          onClick={() => pinned ? unpinProject(cwd) : pinProject(cwd)}>
          {t(pinned ? 'sidebar.unpin' : 'sidebar.pin')}
        </button>
        {(shells.length > 0 || !pinned) && <button onClick={remove}>{removeLabel}</button>}
      </>}
    </ProjectMenu>}
    {preview && <Modal title={preview} className="project-preview" onClose={() => setPreview(undefined)}>
      <FilePreview cwd={cwd} filePath={preview} onClose={() => setPreview(undefined)} />
    </Modal>}
    {closing && <CloseProject cwd={cwd} ids={closing} dismiss={() => setClosing(undefined)} />}
  </div>
}

function Rename({ tab, done }: { tab: TerminalTab; done: () => void }) {
  const { t } = useI18n()
  const cancelled = useRef(false)
  return <input data-inline-rename autoFocus aria-label={t('sidebar.rename')} defaultValue={tab.title}
    onFocus={event => event.target.select()}
    onKeyDown={event => {
      if (event.nativeEvent.isComposing) return
      if (event.key === 'Escape') cancelled.current = true
      if (event.key === 'Escape' || event.key === 'Enter') event.currentTarget.blur()
    }}
    onBlur={event => {
      const title = event.target.value.trim()
      if (!cancelled.current && title) useTerminalStore.getState().updateTab(tab.id, { title })
      done()
    }} />
}

function ProjectMenu({ x, y, children, dismiss }: {
  x: number; y: number; children: React.ReactNode; dismiss: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  useDismiss('menu', true, dismiss)
  useEffect(() => {
    const outside = (e: Event) => { if (!ref.current?.contains(e.target as Node)) dismiss() }
    window.addEventListener('pointerdown', outside)
    window.addEventListener('scroll', outside, true)
    return () => {
      window.removeEventListener('pointerdown', outside)
      window.removeEventListener('scroll', outside, true)
    }
  }, [dismiss])
  return <div ref={ref} className="project-menu" onClick={dismiss}
    style={{ left: Math.max(0, Math.min(x, window.innerWidth - 208)), top: Math.max(0, Math.min(y, window.innerHeight - 208)) }}>
    {children}
  </div>
}

function CloseProject({ cwd, ids, dismiss }: { cwd: string; ids: string[]; dismiss: () => void }) {
  const { t } = useI18n()
  const tabs = useTerminalStore(s => s.tabs)
  const targets = tabs.filter(tab => tab.cwd === cwd && ids.includes(tab.id))
  const [pending, setPending] = useState(false)
  const [failed, setFailed] = useState(false)
  const confirm = async () => {
    setPending(true)
    try {
      // A later session, even under the same directory, was not in the prompt.
      for (const tab of targets) await closeSession(tab.id)
      dismiss()
    } catch {
      setFailed(true)
      setPending(false)
    }
  }
  return <ConfirmDialog title={t('sidebar.closeProject') + ' · ' + basename(cwd)}
    onClose={dismiss} onConfirm={confirm} pending={pending} confirm={t('sidebar.closeProject')}>
    <p>{cwd}</p>
    <p>{t('sidebar.closeHint', { count: String(targets.length) })}</p>
    <ul className="closing-sessions">{targets.map(tab =>
      <li key={tab.id}>#{tabs.indexOf(tab) + 1} {tab.title}{tab.isExited && ' · ' + t('tab.exited')}</li>)}</ul>
    {failed && <p role="alert">{t('sidebar.closeFailed')}</p>}
  </ConfirmDialog>
}
