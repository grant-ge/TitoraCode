import type { Engine } from '../shared/terminal'
import { useLayoutEffect, useCallback, useRef, useEffect, useState } from 'react'
import { recentShell, useTerminalStore } from './stores/terminal'
import { useSettingsStore, applyTheme } from './stores/settings'
import { useDesktop } from './stores/desktop'
import { useNetworkStore } from './stores/network'
import { TerminalView } from './views/terminal/TerminalView'
import { Sidebar } from './views/sidebar/Sidebar'
import { SettingsPanel } from './views/settings/SettingsPanel'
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
  const { tabs, activeTabId, addTab, removeTab, setActiveTab, recovery, restore } = useTerminalStore()
  const environment = useNetworkStore(s => s.environment)
  const activeTab = tabs.find(tab => tab.id === activeTabId)
  const [showSettings, setShowSettings] = useState<boolean | 'cli'>(false)
  const [pendingCloseTabId, setPendingCloseTabId] = useState<string | null>(null)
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
  const [createError, setCreateError] = useState<{ cwd: string; message: string; engine?: Engine } | null>(null)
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
    store.updateTab(tab.id, { previewFile: path })
  }, [])
  const [networkAlert, setNetworkAlert] = useState<{
    type: 'warning' | 'error'; message: string; actionLabel?: string; onAction?: () => void
  } | null>(null)
  useEffect(() => {
    const show = (event: Event) => setNetworkAlert({ type: 'error', message: (event as CustomEvent<string>).detail })
    window.addEventListener('browser-error', show)
    return () => window.removeEventListener('browser-error', show)
  }, [])
  const chatDrawerOpen = useSettingsStore(s => s.chatDrawerOpen)
  const setChatDrawerOpen = useSettingsStore(s => s.setChatDrawerOpen)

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

  const handleNewTab = useCallback(async (cwd?: string, engine?: Engine) => {
    const targetCwd = cwd || (tabs.length > 0 ? tabs[tabs.length - 1].cwd : DEFAULT_CWD)

    // Launch engines in their own PTY, never by typing into a running shell.
    setCreateError(null)
    try {
      const result = await window.api.pty.create({ cwd: targetCwd, engine })
      if ('error' in result) throw new Error(result.error || t('tab.createFailed'))
      setShowHistory(false)
      addTab(result)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setCreateError({ cwd: targetCwd, engine, message: message === 'cli_missing' ? t('cli.unavailable') : message })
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
        if (activeTabId) handleCloseTab(activeTabId)
      }),
      window.api.menu.onSwitchTab((index) => {
        if (tabs[index]) selectTerminal(tabs[index].id)
      }),
      window.api.menu.onOpenFolder((path) => handleNewTab(path))
    ]
    return () => unsubs.forEach(fn => { try { fn?.() } catch { /* ignore */ } })
  }, [handleSelectDirectory, handleCloseTab, activeTabId, tabs, selectTerminal])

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
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setShowCommandPalette(prev => !prev)
      }
      if ((e.metaKey || e.ctrlKey) && e.key === 'b') {
        e.preventDefault()
        const { sidebarCollapsed, setSidebarCollapsed } = useSettingsStore.getState()
        setSidebarCollapsed(!sidebarCollapsed)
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
      if (e.shiftKey && e.key === 'Tab' && !e.metaKey && !e.ctrlKey) {
        const active = document.activeElement
        if (active?.closest('.xterm') || active?.tagName === 'INPUT' || active?.tagName === 'TEXTAREA') return
        e.preventDefault()
        const store = useTerminalStore.getState()
        const tab = store.tabs.find(t => t.id === store.activeTabId)
        if (!tab?.ptyId || tab.isRunning) return
        const modes = ['suggest', 'autoedit', 'fullauto'] as const
        const cmds: Record<string, string> = { suggest: '/permissions suggest\n', autoedit: '/permissions auto-edit\n', fullauto: '/permissions full-auto\n' }
        const idx = modes.indexOf((tab.mode || 'suggest') as any)
        const next = modes[(idx + 1) % modes.length]
        window.api.pty.write(tab.ptyId, cmds[next])
        store.updateTab(tab.id, { mode: next })
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [openProject])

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

  const environmentKey = environment.stage ? undefined : environment.appProxy?.key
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
        onSettings={() => setShowSettings(true)}
        onToggleChat={() => useSettingsStore.getState().toggleChatDrawer()}
        chatDrawerOpen={chatDrawerOpen}
      />
      <div style={{ display: 'flex', flex: 1, overflow: 'hidden' }}>
        <Sidebar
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
            <button onClick={() => void handleNewTab(createError.cwd, createError.engine)}>{t('setup.retry')}</button>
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
                <button onClick={() => void handleNewTab(activeTab.cwd, activeTab.engine)}>{t('tab.reopen')}</button>
              </div>}
              {stale && activeTab.dismissedEnvironment !== environmentKey && (
                <div role="status" className="terminal-notice">
                  <span>
                    {t('nodes.workspaceChanged')}
                  </span>
                  <button onClick={() => void newTerminalHere(activeTab)}>{t('network.newHere')}</button>
                  <button onClick={() => {
                    useTerminalStore.getState().updateTab(activeTab.id, { dismissedEnvironment: environmentKey })
                    requestFocus(n => n + 1)
                  }}>{t('network.keepTerminal')}</button>
                </div>
              )}
              <div style={{ flex: 1, position: 'relative', overflow: 'hidden', display: 'flex' }}>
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
                {previewFile && (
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
          <StatusBar onSettings={() => setShowSettings(true)}
            onHistory={() => setShowHistory(value => !value)}
            onLaunch={async engine => {
              if (window.api.cliVersions && !(await window.api.cli.getInfo(engine, false)).installed) {
                setShowSettings('cli')
                return
              }
              const current = activeTab?.ptyId ? await window.api.pty.cwd(activeTab.ptyId).catch(() => null) : null
              const cwd = current || activeTab?.cwd || await window.api.shell.selectDirectory()
              if (cwd) await handleNewTab(cwd, engine)
            }} />
        </div>
        {chatDrawerOpen && (
          <ChatErrorBoundary onFallbackToCliMode={() => setChatDrawerOpen(false)}>
            <ChatDrawer onClose={() => setChatDrawerOpen(false)} />
          </ChatErrorBoundary>
        )}
      </div>

      {showSettings && <SettingsPanel openCli={showSettings === 'cli'} onClose={() => { setShowSettings(false); requestFocus(n => n + 1) }} />}
      {showCommandPalette && (
        <CommandPalette
          onClose={() => setShowCommandPalette(false)}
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

function TitleTabBar({ tabs, environmentKey, onShowEnvironment, activeTabId, onSelect, onClose, onNew, onNewHere, pendingCloseTabId, onCommandPalette, onSettings, onToggleChat, chatDrawerOpen }: {
  onNewHere: (tab: TerminalTab) => void
  environmentKey?: string; onShowEnvironment: (id: string) => void
  tabs: TerminalTab[]; activeTabId: string | null; pendingCloseTabId: string | null
  onSelect: (id: string) => void; onClose: (id: string) => void; onNew: () => void
  onCommandPalette?: () => void; onSettings?: () => void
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
  const [hoveredBtn, setHoveredBtn] = useState<string | null>(null)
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
      <div
        className="titlebar-no-drag"
        onClick={onNew}
        onMouseEnter={() => setHoveredBtn('new')}
        onMouseLeave={() => setHoveredBtn(null)}
        style={{
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          width: 28, height: 28, alignSelf: 'center',
          color: 'var(--text-muted)', cursor: 'pointer', fontSize: 16,
          borderRadius: 6,
          background: hoveredBtn === 'new' ? 'var(--bg-hover)' : 'transparent',
          transition: 'background 0.12s',
        }}
      >+</div>
      <div style={{ flex: 1 }} />
      <div className="titlebar-no-drag" style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
        <div
          onClick={onCommandPalette}
          onMouseEnter={() => setHoveredBtn('cmd')}
          onMouseLeave={() => setHoveredBtn(null)}
          title="Commands (⌘K)"
          style={{
            width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 6, cursor: 'pointer', color: 'var(--text-muted)',
            background: hoveredBtn === 'cmd' ? 'var(--bg-hover)' : 'transparent',
            transition: 'background 0.12s',
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="11" cy="11" r="8" /><line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
        </div>
        <div
          onClick={onSettings}
          onMouseEnter={() => setHoveredBtn('settings')}
          onMouseLeave={() => setHoveredBtn(null)}
          title="Settings"
          style={{
            width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 6, cursor: 'pointer', color: 'var(--text-muted)',
            background: hoveredBtn === 'settings' ? 'var(--bg-hover)' : 'transparent',
            transition: 'background 0.12s',
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.32 9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z" />
          </svg>
        </div>
        {onToggleChat && <div
          onClick={onToggleChat}
          onMouseEnter={() => setHoveredBtn('chat')}
          onMouseLeave={() => setHoveredBtn(null)}
          title={`Chat (${isMac ? '⌘' : 'Ctrl+'}⇧L)`}
          className="titlebar-no-drag"
          style={{
            width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 6, cursor: 'pointer',
            color: chatDrawerOpen ? 'var(--accent)' : 'var(--text-muted)',
            background: chatDrawerOpen ? 'var(--accent-subtle)' : hoveredBtn === 'chat' ? 'var(--bg-hover)' : 'transparent',
            transition: 'background 0.12s, color 0.12s',
          }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M21 15a2 2 0 01-2 2H7l-4 4V5a2 2 0 012-2h14a2 2 0 012 2z" />
          </svg>
        </div>}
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
  const [hoveredItem, setHoveredItem] = useState<string | null>(null)

  const ideScheme = IDE_SCHEMES[ideChoice] || 'vscode://'
  const ideName = ideChoice === 'vscode' ? 'VS Code' : ideChoice === 'cursor' ? 'Cursor' : 'Zed'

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
    <div
      style={{
        position: 'fixed', left: x, top: y, zIndex: 9999,
        background: 'var(--bg-secondary)', border: '1px solid var(--border)',
        borderRadius: 6, padding: '4px 0', minWidth: 180,
        boxShadow: '0 4px 16px rgba(0,0,0,0.4)', fontSize: 13
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {menuItems.map((item) => (
        <div key={item.key}>
          {item.separator && (
            <div style={{ height: 1, background: 'var(--border)', margin: '4px 8px' }} />
          )}
          <div
            data-testid={'tab-menu-' + item.key}
            onClick={item.onClick}
            onMouseEnter={() => setHoveredItem(item.key)}
            onMouseLeave={() => setHoveredItem(null)}
            style={{
              padding: '6px 16px', cursor: 'pointer',
              color: 'var(--text-primary)',
              background: hoveredItem === item.key ? 'var(--bg-hover)' : 'transparent',
              transition: 'background 0.1s'
            }}
          >
            {item.label}
          </div>
        </div>
      ))}
    </div>
  )
}

function WelcomeScreen({ onOpenFolder, onOpenProject }: { onOpenFolder: () => void; onOpenProject: (cwd: string) => void }) {
  const { t } = useI18n()
  const [hovered, setHovered] = useState<string | null>(null)
  const recentDirs = getRecentProjects()

  const cards = [
    ...(recentDirs.length > 0
      ? [{
          key: 'recent',
          icon: (
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5">
              <circle cx="12" cy="12" r="10" /><polyline points="12 6 12 12 16 14" />
            </svg>
          ),
          title: t('welcome.cardRecent'),
          desc: t('welcome.cardRecentDesc'),
          onClick: () => onOpenProject(recentDirs[0]),
        }]
      : []),
    {
      key: 'open',
      icon: (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5">
          <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
        </svg>
      ),
      title: t('welcome.cardNew'),
      desc: t('welcome.cardNewDesc'),
      onClick: onOpenFolder,
    },
  ]

  return (
    <div style={{
      flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center',
      justifyContent: 'center', gap: 16, padding: 32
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
        <div
          onClick={onOpenFolder}
          onMouseEnter={() => setHovered('title')}
          onMouseLeave={() => setHovered(null)}
          style={{
            fontSize: 15, color: 'var(--text-muted)', cursor: 'pointer',
            opacity: hovered === 'title' ? 0.8 : 1, transition: 'opacity 0.15s',
          }}
        >
          {t('welcome.openProject')} <span style={{ fontSize: 12 }}>▾</span>
        </div>
      </div>

      <div style={{
        display: 'flex', gap: 12, marginTop: 24, marginBottom: 16, flexWrap: 'wrap', justifyContent: 'center'
      }}>
        {cards.map((card) => (
          <div
            key={card.key}
            onClick={card.onClick}
            onMouseEnter={() => setHovered(card.key)}
            onMouseLeave={() => setHovered(null)}
            style={{
              width: 200, padding: '16px 16px 14px', borderRadius: 10,
              border: '1px solid var(--border)', cursor: 'pointer',
              background: hovered === card.key ? 'var(--bg-hover)' : 'transparent',
              transform: hovered === card.key ? 'translateY(-2px)' : 'none',
              boxShadow: hovered === card.key ? '0 4px 12px rgba(0,0,0,0.15)' : 'none',
              transition: 'all 0.2s ease',
            }}
          >
            <div style={{ marginBottom: 10 }}>{card.icon}</div>
            <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', marginBottom: 3 }}>{card.title}</div>
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>{card.desc}</div>
          </div>
        ))}
      </div>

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
        <span><kbd style={kbdStyle}>⇧Tab</kbd> {t('welcome.hintMode')}</span>
        <span><kbd style={kbdStyle}>⌘F</kbd> {t('welcome.hintSearch')}</span>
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
