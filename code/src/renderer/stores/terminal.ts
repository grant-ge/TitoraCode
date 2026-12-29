import { create } from 'zustand'
import type { TerminalSession } from '../../shared/terminal'

export interface TerminalTab extends Omit<TerminalSession, 'exited'> {
  ptyId: string | null
  title: string
  dismissedEnvironment?: string
  previewFile?: string
  gitBranch?: string
  model?: string
  isRunning?: boolean
  isExited?: boolean
}

interface TerminalState {
  tabs: TerminalTab[]
  recent: string[]
  recovery: 'idle' | 'pending' | 'ready' | 'failed'
  closedDuringRestore: string[]
  restore: () => Promise<void>
  activeTabId: string | null
  addTab: (session: TerminalSession) => void
  removeTab: (id: string) => void
  setActiveTab: (id: string) => void
  updateTab: (id: string, updates: Partial<TerminalTab>) => void
  /** Find tab by ptyId */
  getTabByPtyId: (ptyId: string) => TerminalTab | undefined
}

const recentKey = 'workspace-recent-shells'

// Recency is a hint, never the source of truth for a live shell.
const maxRecent = 64
function savedOrder() {
  try {
    const value = sessionStorage.getItem(recentKey)
    return value && value.length <= 4096 ? value.split(',', maxRecent) : []
  } catch {
    return []
  }
}

function tabForSession(session: TerminalSession): TerminalTab {
  const { id, cwd, engine, exited, ...environment } = session
  const name = cwd.replace(/\\/g, '/').split('/').pop() || 'terminal'
  const title = engine ? (engine === 'codex' ? 'Codex' : 'Claude') + ' · ' + name : name
  return { ...environment, id, ptyId: id, cwd, engine, title, isExited: exited }
}

export function recentShell(tabs: TerminalTab[], recent: string[], cwd?: string) {
  const live = tabs.filter(tab => !tab.isExited && (cwd === undefined || tab.cwd === cwd))
  const byId = new Map(live.map(tab => [tab.id, tab]))
  const first = recent.find(id => byId.has(id))
  return first ? byId.get(first) : live.at(-1)
}

function activated(id: string, recent: string[]) {
  return { activeTabId: id, recent: [id, ...recent.filter(key => key !== id)] }
}

export const useTerminalStore = create<TerminalState>((set, get) => ({
  tabs: [],
  recent: [],
  recovery: 'idle',
  closedDuringRestore: [],
  restore: async () => {
    if (get().recovery === 'pending' || get().recovery === 'ready') return
    set({ recovery: 'pending' })
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const sessions = await Promise.race([
        window.api.pty.sessions(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Session query timed out')), 8000)
        }),
      ])
      // A user can open or close a tab while the native snapshot is in flight.
      // Preserve newer tab state and never revive a tab closed in the meantime.
      const state = get()
      const excluded = new Set([...state.closedDuringRestore, ...state.tabs.map(tab => tab.id)])
      const restored: TerminalTab[] = []
      for (const session of sessions) {
        if (excluded.has(session.id)) continue
        restored.push(tabForSession(session))
        excluded.add(session.id)
      }
      const tabs = [...restored, ...state.tabs]
      const ids = new Set(tabs.map(tab => tab.id))
      const recent = [...new Set([...state.recent, ...savedOrder(), ...[...ids].reverse()])]
        .filter(id => ids.has(id))
      const active = state.activeTabId ?? recentShell(tabs, recent)?.id ?? recent[0]
      set({ tabs, recovery: 'ready', closedDuringRestore: [], ...(active && activated(active, recent)) })
    } catch {
      set({ recovery: 'failed', closedDuringRestore: [] })
    } finally {
      clearTimeout(timer)
    }
  },
  activeTabId: null,

  addTab: session => set(state => {
    const tab = tabForSession(session)
    // A snapshot can include this PTY before its create response arrives.
    if (state.tabs.some(existing => existing.id === tab.id)) return activated(tab.id, state.recent)
    return { tabs: [...state.tabs, tab], ...activated(tab.id, state.recent) }
  }),

  removeTab: (id) =>
    set((state) => {
      const tabs = state.tabs.filter((t) => t.id !== id)
      const recent = state.recent.filter(key => key !== id)
      const active = state.activeTabId === id
        ? recentShell(tabs, recent)?.id ?? recent[0]
        : state.activeTabId
      return {
        tabs,
        closedDuringRestore: state.recovery === 'pending' ? [...state.closedDuringRestore, id] : state.closedDuringRestore,
        ...(active ? activated(active, recent) : { recent, activeTabId: null }),
      }
    }),

  setActiveTab: (id) => set(state =>
    id === state.activeTabId || !state.tabs.some(tab => tab.id === id) ? state : activated(id, state.recent)
  ),

  updateTab: (id, updates) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...updates } : t))
    })),

  getTabByPtyId: (ptyId) => get().tabs.find((t) => t.ptyId === ptyId)
}))

// Keep only IDs, scoped to the current renderer window. Rust owns the PTYs.
useTerminalStore.subscribe((state, previous) => {
  if (state.recent === previous.recent || state.recovery === 'pending') return
  try {
    sessionStorage.setItem(recentKey, state.recent.slice(0, maxRecent).join(','))
  } catch {
    // Disabled storage or exhausted quota must not abort other store listeners.
  }
})

// Only remove the tab after the host acknowledges the exact PTY requested.
// A failed IPC call leaves the session visible for a retry.
export async function closeSession(id: string) {
  const tab = useTerminalStore.getState().tabs.find(item => item.id === id)
  if (!tab) return
  if (tab.ptyId) await window.api.pty.kill(tab.ptyId)
  useTerminalStore.getState().removeTab(id)
}
