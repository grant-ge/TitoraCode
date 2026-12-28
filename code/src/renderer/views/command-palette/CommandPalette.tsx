import { Modal } from '../../components/Modal'
import { useState, useEffect, useRef } from 'react'
import { useTerminalStore } from '../../stores/terminal'
import { useI18n } from '../../i18n'

const RECENT_KEY = 'titora-recent-commands'
const MAX_RECENT = 5

interface Command {
  id: string
  label: string
  category: string
  shortcut?: string
  action: () => void
}

export function CommandPalette({ onClose, onNewTab, onSettings, onNetwork, onToggleTheme }: {
  onClose: () => void
  onNewTab: () => void
  onSettings: () => void
  onNetwork: () => void
  onToggleTheme: () => void
}) {
  const [query, setQuery] = useState('')
  const [selectedIndex, setSelectedIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const { t } = useI18n()

  const recentIds = query ? [] : getRecentCommands().filter(id => !id.startsWith('/'))

  const tab = useTerminalStore(s => s.tabs.find(item => item.id === s.activeTabId))
  const commands: Command[] = [
    { id: 'new-tab', label: t('cmdPalette.newTab'), category: 'TitoraCode', shortcut: isMac ? '⌘T' : 'Ctrl+T', action: onNewTab },
    { id: 'settings', label: t('cmdPalette.settings'), category: 'TitoraCode', action: onSettings },
    { id: 'toggle-theme', label: t('cmdPalette.toggleTheme'), category: 'TitoraCode', action: onToggleTheme },
  ]
  if (window.api.browser) commands.push({
    id: 'browser', label: t('statusbar.openBrowser'), category: 'TitoraCode', action: () => void window.api.browser?.openEmpty(),
  })
  if (window.api.mihomo) commands.push(
    { id: 'nodes', label: t('net.switch'), category: t('settings.network'), action: onNetwork },
    { id: 'network', label: t('net.manage'), category: t('settings.network'), action: onSettings },
  )
  // Even a CLI-launched tab may now be waiting at an interactive prompt.
  // Insert only, never send Return or write to a newly selected terminal.
  if (tab?.engine === 'claude' && !tab.isExited && tab.ptyId) {
    for (const text of ['/model', '/compact', '/permissions', '/status', '/help', '/clear', '/config']) {
      commands.push({
        id: text, label: text, category: t('cmdPalette.insert') + ' · ' + tab.title,
        action: () => {
          if (useTerminalStore.getState().activeTabId === tab.id && tab.ptyId) window.api.pty.write(tab.ptyId, text)
        },
      })
    }
  }

  // Filter by query (substring match)
  const filtered = query
    ? commands.filter(c => c.label.toLowerCase().includes(query.toLowerCase()) || c.category.toLowerCase().includes(query.toLowerCase()))
    : commands

  // Sort: recent first, then by category
  const sorted = [...filtered].sort((a, b) => {
    const aRecent = recentIds.indexOf(a.id)
    const bRecent = recentIds.indexOf(b.id)
    if (aRecent !== -1 && bRecent === -1) return -1
    if (aRecent === -1 && bRecent !== -1) return 1
    if (aRecent !== -1 && bRecent !== -1) return aRecent - bRecent
    return 0
  })

  // Group by category for display
  const groups: { category: string; items: Command[] }[] = []
  const recentItems = sorted.filter(c => recentIds.includes(c.id))
  const nonRecentItems = sorted.filter(c => !recentIds.includes(c.id))

  if (recentItems.length > 0 && !query) {
    groups.push({ category: t('cmdPalette.recent'), items: recentItems })
  }
  const cats = [...new Set(nonRecentItems.map(c => c.category))]
  cats.forEach(cat => {
    groups.push({ category: cat, items: nonRecentItems.filter(c => c.category === cat) })
  })

  const flatItems = groups.flatMap(g => g.items)

  const executeCommand = (cmd: Command) => {
    saveRecentCommand(cmd.id)
    cmd.action()
    onClose()
  }

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setSelectedIndex(i => Math.max(0, Math.min(i + delta, flatItems.length - 1)))
    } else if (event.key === 'Enter') {
      // WebKit can deliver the subsequent keypress to a newly focused PTY.
      event.preventDefault()
      const cmd = flatItems[selectedIndex]
      if (cmd && !event.repeat) executeCommand(cmd)
    }
  }

  // Reset selection when query changes
  useEffect(() => { setSelectedIndex(0) }, [query])

  // Auto-focus input
  useEffect(() => { inputRef.current?.focus() }, [])

  let itemIndex = -1

  return (
    <Modal title={t('sidebar.commands')} onClose={onClose} className="command-dialog">
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 480, maxHeight: 400, background: 'var(--bg-secondary)',
          borderRadius: 12, border: '1px solid var(--border)',
          boxShadow: '0 8px 32px rgba(0,0,0,0.5)',
          display: 'flex', flexDirection: 'column',
          animation: 'scaleIn 0.15s ease-out',
          alignSelf: 'flex-start',
        }}
      >
        {/* Search input */}
        <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
          <input
            ref={inputRef}
            onKeyDown={onKeyDown}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('cmdPalette.placeholder')}
            style={{
              width: '100%', height: 32, background: 'transparent', border: 'none',
              color: 'var(--text-primary)', fontSize: 15, outline: 'none',
            }}
          />
        </div>
        {/* Command list */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '4px 0' }}>
          {groups.map((group) => (
            <div key={group.category}>
              <div style={{
                padding: '6px 16px', fontSize: 11, fontWeight: 600,
                color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5,
                borderLeft: '2px solid var(--accent)', marginLeft: 8,
                paddingLeft: 8,
              }}>
                {group.category}
              </div>
              {group.items.map((cmd) => {
                itemIndex++
                const idx = itemIndex
                const isSelected = idx === selectedIndex
                return (
                  <div
                    key={cmd.id}
                    onClick={() => executeCommand(cmd)}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    style={{
                      height: 36, display: 'flex', alignItems: 'center', padding: '0 16px',
                      cursor: 'pointer', fontSize: 13,
                      color: 'var(--text-primary)',
                      background: isSelected ? 'var(--bg-hover)' : 'transparent',
                      transition: 'background 0.08s',
                    }}
                  >
                    <span style={{ flex: 1 }}>{cmd.label}</span>
                    {cmd.shortcut && (
                      <span style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace' }}>
                        {cmd.shortcut}
                      </span>
                    )}
                  </div>
                )
              })}
            </div>
          ))}
          {flatItems.length === 0 && (
            <div style={{ padding: '16px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>
              {t('cmdPalette.noResults')}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}

const isMac = typeof window !== 'undefined' && navigator.platform?.includes('Mac')

function getRecentCommands(): string[] {
  try {
    const raw = localStorage.getItem(RECENT_KEY)
    const ids: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(ids) ? ids.filter(id => typeof id === 'string').slice(0, MAX_RECENT) : []
  } catch { return [] }
}

function saveRecentCommand(id: string) {
  try {
    const list = getRecentCommands().filter(c => c !== id)
    list.unshift(id)
    localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENT)))
  } catch { /* ignore */ }
}
