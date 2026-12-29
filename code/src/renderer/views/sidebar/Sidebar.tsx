import { useState } from 'react'
import { useSettingsStore } from '../../stores/settings'
import { useI18n } from '../../i18n'
import { ProjectList, type ProjectActions } from './ProjectList'

export function Sidebar({ folded, onSettings, onNewSession, onCommandPalette, ...actions }: ProjectActions & {
  folded: boolean
  onSettings: () => void
  onNewSession: () => void
  onCommandPalette: () => void
}) {
  const { sidebarCollapsed, setSidebarCollapsed } = useSettingsStore()
  const [hoveredAction, setHoveredAction] = useState<string | null>(null)
  const { t } = useI18n()
  const shortcut = window.api.platform === 'darwin' ? '⌘K' : 'Ctrl+K'

  const topActionBtnStyle = (key: string) => ({
    display: 'flex', width: '100%', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 6, cursor: 'pointer', fontSize: 13,
    color: hoveredAction === key ? 'var(--text-primary)' : 'var(--text-secondary)',
    background: hoveredAction === key ? 'var(--bg-hover)' : 'transparent',
    transition: 'background 0.12s, color 0.12s',
    fontWeight: 500 as const,
  })

  if (sidebarCollapsed || folded) {
    return (
      <aside style={{
        width: 44, background: 'var(--bg-secondary)', borderRight: '1px solid var(--border)',
        display: 'flex', flexDirection: 'column', alignItems: 'center', flexShrink: 0, padding: '10px 0',
      }}>
        <button
          onClick={() => {
            if (folded) useSettingsStore.getState().setChatDrawerOpen(false)
            setSidebarCollapsed(false)
          }}
          onMouseEnter={() => setHoveredAction('expand')}
          onMouseLeave={() => setHoveredAction(null)}
          title={t('sidebar.expand')}
          style={{
            width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 6, cursor: 'pointer', marginBottom: 4,
            color: hoveredAction === 'expand' ? 'var(--text-primary)' : 'var(--text-muted)',
            background: hoveredAction === 'expand' ? 'var(--bg-hover)' : 'transparent',
            transition: 'background 0.12s, color 0.12s',
          }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
        <button
          onClick={onNewSession}
          onMouseEnter={() => setHoveredAction('new')}
          onMouseLeave={() => setHoveredAction(null)}
          title={t('sidebar.newSession')}
          style={{
            width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 6, cursor: 'pointer', marginBottom: 4,
            color: hoveredAction === 'new' ? 'var(--text-primary)' : 'var(--text-muted)',
            background: hoveredAction === 'new' ? 'var(--bg-hover)' : 'transparent',
            transition: 'background 0.12s, color 0.12s',
          }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
        </button>
        <button
          onClick={onCommandPalette}
          onMouseEnter={() => setHoveredAction('cmd')}
          onMouseLeave={() => setHoveredAction(null)}
          title={t('sidebar.commands') + ' ' + shortcut}
          style={{
            width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 6, cursor: 'pointer',
            color: hoveredAction === 'cmd' ? 'var(--text-primary)' : 'var(--text-muted)',
            background: hoveredAction === 'cmd' ? 'var(--bg-hover)' : 'transparent',
            transition: 'background 0.12s, color 0.12s',
          }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
          </svg>
        </button>
        <div style={{ flex: 1 }} />
        <button
          onClick={onSettings}
          onMouseEnter={() => setHoveredAction('settings')}
          onMouseLeave={() => setHoveredAction(null)}
          title={t('sidebar.settings')}
          style={{
            width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center',
            borderRadius: 6, cursor: 'pointer',
            color: hoveredAction === 'settings' ? 'var(--text-primary)' : 'var(--text-muted)',
            background: hoveredAction === 'settings' ? 'var(--bg-hover)' : 'transparent',
            transition: 'background 0.12s, color 0.12s',
          }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.32 9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z" />
          </svg>
        </button>
      </aside>
    )
  }

  return (
    <aside style={{
      width: 'clamp(200px, 20vw, 252px)', background: 'var(--bg-secondary)', borderRight: '1px solid var(--border)',
      display: 'flex', flexDirection: 'column', flexShrink: 0
    }}>
      {/* Top action buttons */}
      <div style={{ padding: '10px 10px 4px' }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 2 }}>
          <button
            onClick={() => setSidebarCollapsed(true)}
            onMouseEnter={() => setHoveredAction('collapse')}
            onMouseLeave={() => setHoveredAction(null)}
            title={t('sidebar.collapse')}
            style={{
              width: 24, height: 24, display: 'flex', alignItems: 'center', justifyContent: 'center',
              borderRadius: 4, cursor: 'pointer', marginRight: 4,
              color: hoveredAction === 'collapse' ? 'var(--text-primary)' : 'var(--text-muted)',
              background: hoveredAction === 'collapse' ? 'var(--bg-hover)' : 'transparent',
              transition: 'background 0.12s, color 0.12s',
            }}
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <div style={{ flex: 1 }} />
        </div>
        <button
          onClick={onNewSession}
          onMouseEnter={() => setHoveredAction('new')}
          onMouseLeave={() => setHoveredAction(null)}
          style={topActionBtnStyle('new')}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z" />
          </svg>
          {t('sidebar.newSession')}
        </button>
        <button
          onClick={onCommandPalette}
          onMouseEnter={() => setHoveredAction('cmd')}
          onMouseLeave={() => setHoveredAction(null)}
          style={topActionBtnStyle('cmd')}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <polyline points="4 17 10 11 4 5" /><line x1="12" y1="19" x2="20" y2="19" />
          </svg>
          {t('sidebar.commands')}
          <span style={{ marginLeft: 'auto', fontSize: 10, color: 'var(--text-muted)', opacity: 0.7 }}>{shortcut}</span>
        </button>
      </div>

      <ProjectList {...actions} />

      {/* Settings */}
      <div style={{ padding: '8px 10px', borderTop: '1px solid var(--border)' }}>
        <button onClick={onSettings} onMouseEnter={() => setHoveredAction('settings')} onMouseLeave={() => setHoveredAction(null)}
          style={topActionBtnStyle('settings')}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.32 9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z" />
          </svg>
          {t('sidebar.settings')}
        </button>
      </div>
    </aside>
  )
}
