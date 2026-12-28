import { CliSources, SessionCli } from './components/CliSource'
import { useDismiss } from './components/useDismiss'
import type { Engine } from '../shared/terminal'
import { useLayoutEffect, useCallback, useRef, useEffect, useState } from 'react'
import { recentShell, useTerminalStore } from './stores/terminal'
import { useSettingsStore, applyTheme } from './stores/settings'
import { useDesktop } from './stores/desktop'
import { useNetworkStore } from './stores/network'
import { TerminalView } from './views/terminal/TerminalView'
import { Sidebar } from './views/sidebar/Sidebar'
import { SettingsPanel } from './views/settings/SettingsPanel'
import { NetworkIndicator, type NetworkPanel } from './views/network/NetworkIndicator'
import { StatusBar } from './views/statusbar/StatusBar'
import { CommandPalette } from './views/command-palette/CommandPalette'
import { HistoryView } from './views/history/HistoryView'
import { FilePreview } from './views/preview/FilePreview'
import { ChatDrawer } from './views/chat/ChatDrawer'
import { ChatErrorBoundary } from './views/chat/ChatErrorBoundary'
import { useChatStream } from './views/chat/hooks/useChatStream'
import { useChatList } from './views/chat/hooks/useChatList'
import { getT, useI18n } from './i18n'

const DEFAULT_CWD = window.api?.homedir || '/'
const isMac = window.api?.platform === 'darwin'

/** Shorten absolute path: replace home dir with ~, normalize separators */
export function shortenPath(p: string): string {
  const home = window.api?.homedir || ''
  if (home && p.startsWith(home)) {
    p = '~' + p.slice(home.length)
  }
  return p.replace(/\\/g, '/')
}

const IDE_SCHEMES: Record<string, string> = {
  vscode: 'vscode://',
  cursor: 'cursor://',
  zed: 'zed://',
}

export function TerminalApp() {
  return <CliSources><Workspace /></CliSources>
}

function Workspace() {
  const { tabs, activeTabId, addTab, removeTab, setActiveTab, recovery, restore } = useTerminalStore()
  const environment = useNetworkStore(s => s.environment)
  const activeTab = tabs.find(tab => tab.id === activeTabId)
  const [showSettings, setShowSettings] = useState<boolean | 'cli' | 'browser'>(false)
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null)
  const [networkPanel, setNetworkPanel] = useState<NetworkPanel>(null)
  const [showCommandPalette, setShowCommandPalette] = useState(false)
  const pendingCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const { t, language } = useI18n()
  const [interrupted, setInterrupted] = useState(!!window.api.interrupted)
  const dismissRecovery = () => {
    setInterrupted(false)
    void window.api.system?.acknowledge().catch(() => {})
  }
  useEffect(() => {
    if (window.api.system) void useDesktop.getState().menu(language === 'zh')
  }, [language])
  const [dragOver, setDragOver] = useState(false)
  const dragCounterRef = useRef(0)
  const [showHistory, setShowHistory] = useState(false)
  const [createError, setCreateError] = useState<{ cwd: string; message: string; engine?: Engine; resume?: boolean } | null>(null)
  const [focusRequest, requestFocus] = useState(0)
  const selectTerminal = useCallback((id: string) => {
    setShowHistory(false)
    setActiveTab(id)
    requestFocus(n => n + 1)
  }, [setActiveTab])
  const previewFile = activeTab?.previewFile
  const showFile = useCallback(async (path: string) => {
    const store = useTerminalStore.getState()
    const tab = store.tabs.find(item => item.id === store.activeTabId)
    if (!tab) return
    if (tab.ptyId && !path.startsWith('/')) {
      if (path.startsWith('~/')) path = window.api.homedir + path.slice(1)
      else path = (await window.api.pty.cwd(tab.ptyId).catch(() => null) || tab.cwd) + '/' + path
    }
    if (useTerminalStore.getState().activeTabId === tab.id) setShowHistory(false)
    store.updateTab(tab.id, { previewFile: path })
  }, [])
  const [networkAlert, setNetworkAlert] = useState<{
    type: 'warning' | 'error'; message: string; actionLabel?: string; onAction?: () => void
  } | null>(null)
  useEffect(() => {
    const show = (event: Event) => setNetworkAlert({ type: 'error', message: (event as CustomEvent<string>).detail })
    window.addEventListener('browser-error', show)
    window.addEventListener('network-error', show)
    return () => {
      window.removeEventListener('browser-error', show)
      window.removeEventListener('network-error', show)
    }
  }, [])
  const chatDrawerOpen = useSettingsStore(s => s.chatDrawerOpen)
  const setChatDrawerOpen = useSettingsStore(s => s.setChatDrawerOpen)

  // Temporarily fold the sidebar without changing the saved preference.
  const [narrow, setNarrow] = useState(() => window.innerWidth < 1040)
  useEffect(() => {
    const media = window.matchMedia('(max-width: 1039px)')
    const changed = () => setNarrow(media.matches)
    changed()
    media.addEventListener('change', changed)
    return () => media.removeEventListener('change', changed)
  }, [])
  const folded = chatDrawerOpen && narrow

  // Chat mode hooks — always active so events aren't missed when drawer is closed
  useChatStream()
  useChatList(chatDrawerOpen)

  // Trigger xterm refit after chat drawer open/close changes flex layout
  useEffect(() => {
    const t = setTimeout(() => window.dispatchEvent(new Event('resize')), 250)
    return () => clearTimeout(t)
  }, [chatDrawerOpen])

  const handleNewTabRef = useRef<(cwd?: string) => void>(() => {})

  useEffect(() => {
    void restore()
  }, [restore])

  const handleNewTab = useCallback(async (cwd?: string, engine?: Engine, resume = false) => {
    const targetCwd = cwd || (tabs.length > 0 ? tabs[tabs.length - 1].cwd : DEFAULT_CWD)

    // Launch engines in their own PTY, never by typing into a running shell.
    setCreateError(null)
    try {
      const result = await window.api.pty.create({ cwd: targetCwd, engine, resume })
      if ('error' in result) throw new Error(result.error || t('tab.createFailed'))
      setShowHistory(false)
      addTab(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setCreateError({ cwd: targetCwd, engine, resume, message: message === 'cli_missing' || message === 'cli_config'
        ? t('cli.unavailable') : message === 'network_unavailable' ? t('tools.networkError') : message })
      return
    }
    saveRecentProject(targetCwd)
  }, [tabs, addTab, t])

  const newTerminalHere = async (tab: TerminalTab) => {
    const cwd = tab.ptyId ? await window.api.pty.cwd(tab.ptyId).catch(() => null) : null
    await handleNewTab(cwd || tab.cwd)
  }

  const openProject = useCallback((cwd: string) => {
    const store = useTerminalStore.getState()
    const existing = recentShell(store.tabs, store.recent, cwd)
    if (existing) selectTerminal(existing.id)
    else void handleNewTabRef.current(cwd)
  }, [selectTerminal])

  useEffect(() => { handleNewTabRef.current = handleNewTab }, [handleNewTab])

  const handleCloseTab = useCallback(
    (tabId: string) => {
      const tab = tabs.find((t) => t.id === tabId)
      if (!tab) return
      if (tab.isExited || pendingCloseTabId === tabId) {
        if (tab.ptyId) window.api.pty.kill(tab.ptyId)
        removeTab(tabId)
        setPendingCloseTabId(null)
        if (pendingCloseTimerRef.current) clearTimeout(pendingCloseTimerRef.current)
        return
      }
      setPendingCloseTabId(tabId)
      if (pendingCloseTimerRef.current) clearTimeout(pendingCloseTimerRef.current)
      pendingCloseTimerRef.current = setTimeout(() => setPendingCloseTabId(null), 3000)
    },
    [tabs, removeTab, pendingCloseTabId]
  )

  const handleSelectDirectory = useCallback(async () => {
    const dir = await window.api.shell.selectDirectory()
    if (dir) handleNewTab(dir)
  }, [handleNewTab])

  useEffect(() => {
    return () => {
      if (pendingCloseTimerRef.current) clearTimeout(pendingCloseTimerRef.current)
    }
  }, [])

  // Menu keyboard shortcuts
  useEffect(() => {
    const unsubs = [
      window.api.menu.onNewTab(() => handleSelectDirectory()),
      window.api.menu.onCloseTab(() => {
        if (showHistory) setShowHistory(false)
        else if (activeTabId) handleCloseTab(activeTabId)
      }),
      window.api.menu.onSwitchTab((index) => {
        if (tabs[index]) selectTerminal(tabs[index].id)
      }),
      window.api.menu.onOpenFolder((path) => handleNewTab(path))
    ]
    return () => unsubs.forEach(fn => { try { fn?.() } catch { /* ignore */ } })
  }, [handleSelectDirectory, handleCloseTab, activeTabId, tabs, selectTerminal, showHistory])

  // Mark tabs as exited when PTY exits
  useEffect(() => {
    const unsub = window.api.pty.onExit((event) => {
      const { updateTab } = useTerminalStore.getState()
      const tab = useTerminalStore.getState().tabs.find(t => t.ptyId === event.id)
      if (tab) updateTab(tab.id, { isExited: true })
    })
    return () => { unsub() }
  }, [])

  useEffect(() => {
    if (!window.api.mihomo) return
    const store = useNetworkStore.getState()
    let received = false
    const offEnvironment = window.api.network.onChange(state => {
      received = true
      store.setEnvironment(state)
    })
    let mounted = true
    window.api.network.state().then(state => {
      if (mounted && !received) store.setEnvironment(state)
    }).catch(() => {
      if (mounted && !received) setNetworkAlert({ type: 'error', message: getT()('network.error') })
    })
    return () => { mounted = false; offEnvironment() }
  }, [])

  // Global keyboard shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setShowCommandPalette(prev => !prev)
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
        e.preventDefault()
        const { sidebarCollapsed, setSidebarCollapsed } = useSettingsStore.getState()
        if (folded) setChatDrawerOpen(false)
        setSidebarCollapsed(folded ? false : !sidebarCollapsed)
      }
      // Cmd+Shift+H: open session history
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'h') {
        e.preventDefault()
        setShowHistory(prev => !prev)
      }
      // Cmd+Shift+L: toggle chat drawer
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'l') {
        e.preventDefault()
        useSettingsStore.getState().toggleChatDrawer()
      }
      // Cmd+Shift+1~5: open pinned project
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key >= '1' && e.key <= '5') {
        e.preventDefault()
        const idx = parseInt(e.key) - 1
        const { pinnedProjects } = useSettingsStore.getState()
        if (pinnedProjects[idx]) {
          openProject(pinnedProjects[idx])
        }
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [openProject, folded, setChatDrawerOpen])

  // Listen for system theme changes
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)')
    const handler = () => applyTheme(useSettingsStore.getState().theme)
    mq.addEventListener('change', handler)
    return () => mq.removeEventListener('change', handler)
  }, [])

  // --- Drag & Drop ---
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current++
    if (e.dataTransfer.types.includes('Files')) {
      setDragOver(true)
    }
  }, [])

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current--
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0
      setDragOver(false)
    }
  }, [])

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
  }, [])

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    e.stopPropagation()
    dragCounterRef.current = 0
    setDragOver(false)
  }, [])

  const environmentKey = environment.stage || (environment.enabled && !environment.appProxy?.actualIp)
    ? undefined : environment.appProxy?.key
  const stale = activeTab && !activeTab.isExited && environmentKey && activeTab.environmentKey !== environmentKey

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', height: '100vh' }}
      data-testid="workspace"
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
    >
      {/* Drag overlay */}
      {dragOver && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 9999,
          background: 'rgba(139, 115, 85, 0.08)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          pointerEvents: 'none',
          animation: 'fadeIn 0.15s ease-out',
        }}>
          <div style={{
            padding: '32px 48px', borderRadius: 16,
            border: '2px dashed var(--accent)',
            background: 'var(--bg-secondary)',
            display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12,
            boxShadow: '0 8px 32px rgba(0,0,0,0.3)',
          }}>
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5">
              <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
              <line x1="12" y1="11" x2="12" y2="17" /><polyline points="9 14 12 11 15 14" />
            </svg>
            <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--text-primary)' }}>
              {t('drag.dropToOpen')}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              {t('drag.hint')}
            </div>
          </div>
        </div>
      )}
      <TitleTabBar
        networkPanel={networkPanel} setNetworkPanel={setNetworkPanel}
        tabs={tabs}
        activeTabId={activeTabId}
        pendingCloseTabId={pendingCloseTabId}
        environmentKey={environmentKey}
        onShowEnvironment={id => {
          selectTerminal(id)
          useTerminalStore.getState().updateTab(id, { dismissedEnvironment: undefined })
        }}
        onSelect={selectTerminal}
        onClose={handleCloseTab}
        onNew={handleSelectDirectory}
        onNewHere={newTerminalHere}
        onCommandPalette={() => setShowCommandPalette(true)}
        onBrowserSettings={() => { setNetworkPanel(null); setShowSettings('browser') }}
        onSettings={() => setShowSettings(true)}
        onToggleChat={() => useSettingsStore.getState().toggleChatDrawer()}
        chatDrawerOpen={chatDrawerOpen}
      />
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar
          folded={folded}
          onSettings={() => setShowSettings(true)}
          onNewSession={handleSelectDirectory}
          onCommandPalette={() => setShowCommandPalette(true)}
          onFileClick={showFile}
          onOpenProject={openProject}
          onSelectTerminal={selectTerminal}
        />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          {recovery === 'failed' && <div className="terminal-notice" role="alert" data-testid="restore-failed">
            <span>{t('terminal.restoreFailed')}</span>
            <button onClick={() => void restore()}>{t('setup.retry')}</button>
          </div>}
          {interrupted && <div className="terminal-notice" role="status" data-testid="workspace-recovery">
            <span>{t('desktop.interrupted')}</span>
            <button onClick={() => { dismissRecovery(); setShowHistory(true) }}>{t('history.title')}</button>
            <button onClick={dismissRecovery}>{t('desktop.dismiss')}</button>
          </div>}
          {createError && <div className="terminal-notice" role="alert">
            <span>{t('tab.createFailed')} · {createError.message}</span>
            <button onClick={() => void handleNewTab(createError.cwd, createError.engine, createError.resume)}>{t('setup.retry')}</button>
            <button onClick={() => setCreateError(null)}>{t('network.cancel')}</button>
          </div>}
          {showHistory && (
            <HistoryView
              onClose={() => setShowHistory(false)}
              onOpenProject={(cwd) => { setShowHistory(false); handleNewTab(cwd) }}
            />
          )}
          {tabs.length === 0 ? (
            !showHistory &&
            <WelcomeScreen onOpenFolder={handleSelectDirectory} onOpenProject={handleNewTab} />
          ) : (
            <div style={{ display: showHistory ? 'none' : 'flex', flex: 1, flexDirection: 'column', minHeight: 0 }}>
              {activeTab?.isExited && <div className="terminal-notice" role="status">
                <span>{t('tab.exited')}</span>
                {activeTab.engine && <button onClick={() => void handleNewTab(activeTab.cwd, activeTab.engine, true)}>{t('tools.resume')}</button>}
                <button onClick={() => void handleNewTab(activeTab.cwd, activeTab.engine)}>{t(activeTab.engine ? 'tools.new' : 'tab.reopen')}</button>
              </div>}
              {stale && activeTab.dismissedEnvironment !== environmentKey && (
                <div role="status" className="terminal-notice">
                  <span>
                    {activeTab.engine ? t('tools.changed', {
                      before: activeTab.timeZone || t('tab.system'),
                      after: 'timeZone' in environment.regional ? environment.regional.timeZone : t('tab.system'),
                    }) : t('nodes.workspaceChanged')}
                  </span>
                  {activeTab.engine ? <>
                    <button title={t('tools.resumeHint')} onClick={() => void handleNewTab(activeTab.cwd, activeTab.engine, true)}>{t('tools.resume')}</button>
                    <button onClick={() => void handleNewTab(activeTab.cwd, activeTab.engine)}>{t('tools.new')}</button>
                  </> : <button onClick={() => void newTerminalHere(activeTab)}>{t('network.newHere')}</button>}
                  <button onClick={() => {
                    useTerminalStore.getState().updateTab(activeTab.id, { dismissedEnvironment: environmentKey })
                    requestFocus(n => n + 1)
                  }}>{t('network.keepTerminal')}</button>
                </div>
              )}
              <div className="terminal-stage" style={{ flex: 1, position: 'relative', overflow: 'hidden', display: 'flex' }}>
                <div style={{ flex: 1, position: 'relative', overflow: 'hidden', background: 'var(--terminal-bg, var(--bg-primary))' }}>
                  {tabs.map((tab) => (
                    <TerminalView
                      key={tab.id}
                      ptyId={tab.ptyId}
                      focusRequest={tab.id === activeTabId ? focusRequest : 0}
                      isActive={!showHistory && tab.id === activeTabId}
                      onFileClick={showFile}
                    />
                  ))}
                </div>
                {!showHistory && previewFile && (
                  <FilePreview
                    key={JSON.stringify([activeTab?.cwd, previewFile])}
                    filePath={previewFile}
                    cwd={tabs.find(t => t.id === activeTabId)?.cwd || DEFAULT_CWD}
                    onClose={() => activeTab && useTerminalStore.getState().updateTab(activeTab.id, { previewFile: undefined })}
                  />
                )}
              </div>
            </div>
          )}
        </div>
        {chatDrawerOpen && (
          <ChatErrorBoundary onFallbackToCliMode={() => setChatDrawerOpen(false)}>
            <ChatDrawer onInstall={() => setShowSettings('cli')} onClose={() => setChatDrawerOpen(false)} />
          </ChatErrorBoundary>
        )}
      </div>

      <StatusBar
        onHistory={() => setShowHistory(value => !value)}
        onLaunch={async engine => {
          if (!(await window.api.cli.getInfo(engine, false)).installed) {
            setShowSettings('cli')
            return
          }
          const current = activeTab?.ptyId ? await window.api.pty.cwd(activeTab.ptyId).catch(() => null) : null
          const cwd = current || activeTab?.cwd || await window.api.shell.selectDirectory()
          if (cwd) await handleNewTab(cwd, engine)
        }} />

      {showSettings && <SettingsPanel openBrowser={showSettings === 'browser'} openCli={showSettings === 'cli'} onClose={() => setShowSettings(false)} />}
      {showCommandPalette && (
        <CommandPalette
          onClose={() => setShowCommandPalette(false)}
          onNetwork={() => setNetworkPanel('nodes')}
          onNewTab={handleSelectDirectory}
          onSettings={() => { setShowCommandPalette(false); setShowSettings(true) }}
          onToggleTheme={() => {
            const { theme, setTheme } = useSettingsStore.getState()
            setTheme(theme === 'dark' ? 'light' : theme === 'light' ? 'auto' : 'dark')
          }}
        />
      )}
      {networkAlert && (
        <NetworkAlertToast
          type={networkAlert.type}
          message={networkAlert.message}
          actionLabel={networkAlert.actionLabel}
          onAction={networkAlert.onAction}
          onDismiss={() => setNetworkAlert(null)}
          bottomOffset={16}
        />
      )}
    </div>
  )
}

// --- Recent projects persistence ---

const RECENT_PROJECTS_KEY = 'titora-recent-projects'
const MAX_RECENT = 10

function saveRecentProject(cwd: string) {
  try {
    const raw = localStorage.getItem(RECENT_PROJECTS_KEY)
    const list: string[] = raw ? JSON.parse(raw) : []
    const filtered = list.filter(p => p !== cwd)
    filtered.unshift(cwd)
    localStorage.setItem(RECENT_PROJECTS_KEY, JSON.stringify(filtered.slice(0, MAX_RECENT)))
  } catch { /* ignore */ }
}

export function getRecentProjects(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_PROJECTS_KEY)
    return raw ? JSON.parse(raw) : []
  } catch { return [] }
}

// --- Sub-components ---

import type { TerminalTab } from './stores/terminal'

function TitleTabBar({ networkPanel, setNetworkPanel, tabs, environmentKey, onShowEnvironment, activeTabId, onSelect, onClose, onNew, onNewHere, pendingCloseTabId, onCommandPalette, onSettings, onBrowserSettings, onToggleChat, chatDrawerOpen }: {
  networkPanel: NetworkPanel; setNetworkPanel: (value: NetworkPanel) => void
  onNewHere: (tab: TerminalTab) => void
  environmentKey?: string; onShowEnvironment: (id: string) => void
  tabs: TerminalTab[]; activeTabId: string | null; pendingCloseTabId: string | null
  onSelect: (id: string) => void; onClose: (id: string) => void; onNew: () => void
  onCommandPalette?: () => void; onSettings: () => void; onBrowserSettings: () => void
  onToggleChat?: () => void; chatDrawerOpen?: boolean
}) {
  const listRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const selected = list.querySelector('[aria-current="true"]')
    const reveal = () => {
      if (list.scrollWidth > list.clientWidth) selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(list)
    if (selected) observer.observe(selected)
    return () => observer.disconnect()
  }, [activeTabId, environmentKey, tabs.length])
  const titles = new Set<string>()
  const duplicates = new Set<string>()
  for (const tab of tabs) {
    if (titles.has(tab.title)) duplicates.add(tab.title)
    titles.add(tab.title)
  }
  const [contextMenu, setContextMenu] = useState<{ tabId: string; x: number; y: number } | null>(null)
  const { t } = useI18n()

  return (
    <div
      className="titlebar-drag"
      style={{
        height: 38, background: 'var(--bg-secondary)', display: 'flex',
        alignItems: 'stretch', borderBottom: '1px solid var(--border)', flexShrink: 0,
        padding: '0 8px'
      }}
    >
      <div className="terminal-tabs titlebar-no-drag" ref={listRef} onWheel={event => {
        if (event.deltaY && !event.deltaX) event.currentTarget.scrollLeft += event.deltaY
      }}>
        {tabs.map((tab, index) => {
          const isActive = tab.id === activeTabId
          const isPendingClose = tab.id === pendingCloseTabId
          return (
            <div
              key={tab.id}
              data-testid="terminal-tab"
              aria-current={isActive}
              data-confirming={isPendingClose}
              className="titlebar-no-drag"
              onClick={() => onSelect(tab.id)}
              onContextMenu={(e) => {
                e.preventDefault()
                setContextMenu({ tabId: tab.id, x: e.clientX, y: e.clientY })
              }}
              title={`${shortenPath(tab.cwd)} · ${tab.timeZone}`}
              style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '0 12px', fontSize: 12,
                color: isActive ? 'var(--text-primary)' : 'var(--text-muted)',
                cursor: 'pointer',
                background: isActive ? 'var(--bg-hover)' : 'transparent',
                borderBottom: isActive ? '2px solid var(--accent)' : '2px solid transparent',
                transition: 'background 0.12s',
              }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
              </svg>
              <span className="terminal-tab-label">{tab.title}</span>
              {tab.cli && <SessionCli cli={tab.cli} />}
              {duplicates.has(tab.title) && <small>#{index + 1}</small>}
              {tab.isExited ? <small>{t('tab.exited')}</small> : tab.isRunning &&
                <span className="terminal-running" title={t('tab.running')} />}
              {!tab.isExited && environmentKey && tab.environmentKey !== environmentKey && (
                <button className="terminal-region" aria-label={t('network.old')} title={t('network.old')}
                  onClick={event => { event.stopPropagation(); onShowEnvironment(tab.id) }}>
                  {tab.region === 'auto' ? t('tab.system') : tab.region.toUpperCase()}
                </button>
              )}
              <span style={{ position: 'relative', display: 'inline-flex' }}>
                <button
                  type="button"
                  className="terminal-tab-close"
                  data-pending={isPendingClose}
                  aria-label={isPendingClose ? t('tab.pressAgainToClose') : t('tab.closeTab')}
                  title={t('tab.closeTab')}
                  onClick={event => { event.stopPropagation(); onClose(tab.id) }}
                >×</button>
                {isPendingClose && (
                  <span role="status" className="terminal-tab-close-hint">
                    {t('tab.pressAgainToClose')}
                  </span>
                )}
              </span>
            </div>
          )
        })}
      </div>
      <button className="titlebar-no-drag workspace-icon" onClick={onNew} title={t('cmdPalette.newTab')}>+</button>
      <div style={{ flex: 1 }} />
      <div className="titlebar-no-drag workspace-tools">
        {(window.api.mihomo || window.api.browser) && <div className="network-tools">
          {window.api.mihomo && <NetworkIndicator panel={networkPanel} setPanel={setNetworkPanel} onSettings={onSettings} />}
          {window.api.browser && <button className="browser-launch" data-testid="open-browser"
            onClick={event => {
              if (event.shiftKey && window.api.browserProfiles) void window.api.browser?.newWindow()
              else void window.api.browser?.openEmpty()
            }}
            title={t('statusbar.openBrowser')} aria-label={t('statusbar.openBrowser')}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <circle cx="12" cy="12" r="10" /><path d="M2 12h20M12 2a15.3 15.3 0 0 1 0 20 15.3 15.3 0 0 1 0-20Z" />
            </svg>
            <span>{t('browser.title')}</span>
          </button>}
          {window.api.browserProfiles && <button className="browser-launch browser-options" data-testid="browser-options"
            aria-label={t('browser.manage')} title={t('browser.manage')} onClick={onBrowserSettings}>
            <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
              <path d="M2 4l4 4 4-4" />
            </svg>
          </button>}
        </div>}
        <button className="workspace-icon" onClick={onCommandPalette}
          title={t('sidebar.commands') + (isMac ? ' (⌘K)' : ' (Ctrl+K)')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </button>
        <button className="workspace-icon" onClick={onSettings} data-testid="open-settings" title={t('sidebar.settings')}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.32 9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z" />
          </svg>
        </button>
        {onToggleChat && <button className="workspace-icon" onClick={onToggleChat} aria-pressed={chatDrawerOpen}
          data-testid="toggle-chat" title={`Chat (${isMac ? '⌘' : 'Ctrl+'}⇧L)`}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
          </svg>
        </button>}
      </div>
      {contextMenu && tabs.some(tab => tab.id === contextMenu.tabId) && (
        <TabContextMenu
          tab={tabs.find(t => t.id === contextMenu.tabId)!}
          onNewHere={onNewHere}
          x={contextMenu.x}
          y={contextMenu.y}
          onClose={() => { onClose(contextMenu.tabId); setContextMenu(null) }}
          onDismiss={() => setContextMenu(null)}
        />
      )}
    </div>
  )
}

function TabContextMenu({ tab, x, y, onNewHere, onClose, onDismiss }: {
  onNewHere: (tab: TerminalTab) => void
  tab: TerminalTab; x: number; y: number
  onClose: () => void; onDismiss: () => void
}) {
  const { t } = useI18n()
  const ideChoice = useSettingsStore((s) => s.ideChoice)

  const ideScheme = IDE_SCHEMES[ideChoice] || 'vscode://'
  const ideName = ideChoice === 'vscode' ? 'VS Code' : ideChoice === 'cursor' ? 'Cursor' : 'Zed'

  useDismiss('menu', true, onDismiss)
  useEffect(() => {
    const handler = () => onDismiss()
    window.addEventListener('click', handler)
    return () => window.removeEventListener('click', handler)
  }, [onDismiss])

  const menuItems: { key: string; label: string; onClick: () => void; separator?: boolean }[] = [
    {
      key: 'new-here',
      label: t('network.newHere'),
      onClick: () => { onNewHere(tab); onDismiss() }
    },
    {
      key: 'finder',
      label: isMac ? t('tab.openInFinder') : t('tab.openInExplorer'),
      onClick: () => { window.api.shell.openPath(tab.cwd); onDismiss() }
    },
    {
      key: 'ide',
      label: t('tab.openInIde', { ide: ideName }),
      onClick: () => { window.api.shell.openExternal(`${ideScheme}file/${tab.cwd}`); onDismiss() }
    },
    {
      key: 'copy',
      label: t('tab.copyPath'),
      onClick: () => { window.api.clipboard.writeText(tab.cwd); onDismiss() }
    },
    {
      key: 'close',
      label: t('tab.closeTab'),
      separator: true,
      onClick: onClose
    }
  ]

  return (
    <div className="project-menu" style={{ left: Math.min(x, window.innerWidth - 208), top: Math.min(y, window.innerHeight - 196) }}
      onClick={e => e.stopPropagation()}>
      {menuItems.map((item) => (
        <div key={item.key}>
          {item.separator && (
            <div style={{ height: 1, background: 'var(--border)', margin: '4px 8px' }} />
          )}
          <button data-testid={'tab-menu-' + item.key} onClick={item.onClick}>{item.label}</button>
        </div>
      ))}
    </div>
  )
}

function WelcomeScreen({ onOpenFolder, onOpenProject }: { onOpenFolder: () => void; onOpenProject: (cwd: string) => void }) {
  const { t } = useI18n()
  const [hovered, setHovered] = useState<string | null>(null)
  const recentDirs = getRecentProjects()

  return (
    <div style={{
      flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center',
      justifyContent: 'safe center', gap: 16, padding: 24, overflowY: 'auto'
    }}>
      <div style={{
        width: 64, height: 64, borderRadius: 16, background: 'var(--accent-subtle)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: 4
      }}>
        <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5">
          <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
        </svg>
      </div>

      <div style={{ textAlign: 'center', marginBottom: 8 }}>
        <div style={{ fontSize: 22, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 }}>
          {t('welcome.letsBuild')}
        </div>
      </div>
      <button className="settings-action primary" onClick={onOpenFolder}>{t('welcome.openProject')}</button>

      {recentDirs.length > 0 && (
        <div style={{ width: '100%', maxWidth: 420, marginTop: 8 }}>
          <div style={{
            fontSize: 11, fontWeight: 600, color: 'var(--text-muted)',
            textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8
          }}>
            {t('welcome.recentProjects')}
          </div>
          {recentDirs.map((dir) => (
            <div
              key={dir}
              onClick={() => onOpenProject(dir)}
              onMouseEnter={() => setHovered(dir)}
              onMouseLeave={() => setHovered(null)}
              style={{
                display: 'flex', alignItems: 'center', gap: 10, padding: 8,
                borderRadius: 6, cursor: 'pointer', fontSize: 13,
                color: hovered === dir ? 'var(--text-primary)' : 'var(--text-secondary)',
                background: hovered === dir ? 'var(--bg-hover)' : 'transparent',
                transition: 'background 0.12s, color 0.12s',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
              </svg>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>
                {shortenPath(dir)}
              </span>
            </div>
          ))}
        </div>
      )}

      {recentDirs.length === 0 && (
        <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
          {t('welcome.noRecent')}
        </div>
      )}

      {/* Keyboard shortcut hints */}
      <div style={{
        display: 'flex', gap: 16, marginTop: 24, fontSize: 11, color: 'var(--text-muted)',
      }}>
        <span><kbd style={kbdStyle}>⌘K</kbd> {t('welcome.hintCommands')}</span>
      </div>
    </div>
  )
}

const kbdStyle: React.CSSProperties = {
  display: 'inline-block', padding: '1px 5px', borderRadius: 3,
  border: '1px solid var(--border)', background: 'var(--bg-tertiary)',
  fontFamily: 'inherit', fontSize: 10, lineHeight: '16px',
}

function NetworkAlertToast({ type, message, actionLabel, onAction, onDismiss, bottomOffset }: {
  type: 'warning' | 'error'
  message: string
  actionLabel?: string
  onAction?: () => void
  onDismiss: () => void
  bottomOffset: number
}) {
  const accentColor = type === 'error' ? 'var(--error, #ef4444)' : 'var(--warning-text, #f59e0b)'
  const btnStyle: React.CSSProperties = {
    padding: '4px 12px', borderRadius: 4, border: 'none',
    background: accentColor, color: '#fff', cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap',
  }
  return (
    <div style={{
      position: 'fixed', bottom: bottomOffset, right: 16,
      background: 'var(--bg-secondary)',
      border: `1px solid ${accentColor}`,
      borderRadius: 8, padding: '12px 16px',
      display: 'flex', alignItems: 'center', gap: 12,
      fontSize: 13, color: 'var(--text-primary)',
      boxShadow: '0 4px 12px rgba(0,0,0,0.3)', zIndex: 1000, minWidth: 260, maxWidth: 360,
    }}>
      <span style={{
        width: 8, height: 8, borderRadius: '50%', background: accentColor,
        flexShrink: 0,
        animation: type === 'error' ? 'pulse 1s infinite' : undefined,
      }} />
      <span style={{ flex: 1 }}>{message}</span>
      {actionLabel && onAction && (
        <button onClick={() => { onAction(); onDismiss() }} style={btnStyle}>{actionLabel}</button>
      )}
      <span onClick={onDismiss} style={{ cursor: 'pointer', opacity: 0.5, fontSize: 16, lineHeight: 1 }}>×</span>
    </div>
  )
}
