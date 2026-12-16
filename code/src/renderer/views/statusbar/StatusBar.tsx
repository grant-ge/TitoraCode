import { WorkspaceActions } from './WorkspaceActions'
import type { Engine } from '../../../shared/terminal'
import { useState, useEffect } from 'react'
import { useTerminalStore } from '../../stores/terminal'
import { useI18n } from '../../i18n'
import { NetworkIndicator } from './NetworkIndicator'

export function StatusBar({ onSettings, onHistory, onLaunch }: {
  onSettings: () => void
  onHistory: () => void
  onLaunch: (engine: Engine) => Promise<void>
}) {
  const { tabs, activeTabId, updateTab } = useTerminalStore()
  const { t } = useI18n()
  const [windowWidth, setWindowWidth] = useState(window.innerWidth)

  const activeTab = tabs.find((tab) => tab.id === activeTabId)


  // Fetch git branch for active tab
  useEffect(() => {
    if (!activeTab?.cwd || !activeTab.id) return
    let current = true
    // Skip transient tabs when cycling through several projects.
    const timer = setTimeout(async () => {
      const branch = await window.api.git.getBranch(activeTab.cwd).catch(() => null) ?? undefined
      const tab = useTerminalStore.getState().tabs.find(t => t.id === activeTab.id)
      if (current && tab && tab.gitBranch !== branch) updateTab(tab.id, { gitBranch: branch })
    }, 120)
    return () => { current = false; clearTimeout(timer) }
  }, [activeTab?.cwd, activeTab?.id])

  // Track window width for responsive layout
  useEffect(() => {
    const handler = () => setWindowWidth(window.innerWidth)
    window.addEventListener('resize', handler)
    return () => window.removeEventListener('resize', handler)
  }, [])

  const isMedium = windowWidth < 900
  const truncateBranch = (branch: string) =>
    branch.length > 20 ? branch.slice(0, 18) + '...' : branch

  return (
    <div style={{
      height: 24, background: 'var(--bg-secondary)', display: 'flex',
      alignItems: 'center', padding: '0 12px', borderTop: '1px solid var(--border)',
      fontSize: 12, color: 'var(--text-muted)', flexShrink: 0, gap: 12
    }}>
      {/* Network indicator — colored dot + latency, click for detail popover */}
      {window.api.mihomo ? <NetworkIndicator onSettings={onSettings} /> : <span>Tauri · {t('network.phase.off')}</span>}

      {/* Git branch — SVG icon */}
      {!isMedium && activeTab?.gitBranch && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }} title={activeTab.gitBranch}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="18" cy="6" r="3" /><circle cx="6" cy="18" r="3" /><path d="M6 15V9a6 6 0 006 6h3" />
          </svg>
          {truncateBranch(activeTab.gitBranch)}
        </div>
      )}

      {/* Browser button */}
      {window.api.browser && <div
        data-testid="open-browser"
        onClick={() => void window.api.browser?.openEmpty()}
        style={{
          display: 'flex', alignItems: 'center',
          cursor: 'pointer', opacity: 0.7,
        }}
        title={t('statusbar.openBrowser')}
        onMouseEnter={e => (e.currentTarget.style.opacity = '1')}
        onMouseLeave={e => (e.currentTarget.style.opacity = '0.7')}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <line x1="2" y1="12" x2="22" y2="12" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
      </div>}

      <div style={{ flex: 1 }} />

      <WorkspaceActions onHistory={onHistory} onLaunch={onLaunch} />
    </div>
  )
}
