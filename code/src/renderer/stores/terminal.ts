import { create } from 'zustand'

export interface TerminalTab {
  id: string
  ptyId: string | null
  title: string
  cwd: string
  region: string
  environmentVersion: number
  environmentKey: string
  timeZone: string
  dismissedEnvironment?: string
  gitBranch?: string
  model?: string
  isRunning?: boolean
  isExited?: boolean
  mode?: 'suggest' | 'autoedit' | 'fullauto'
}

interface TerminalState {
  tabs: TerminalTab[]
  recent: string[]
  restore: (tabs: TerminalTab[]) => void
  activeTabId: string | null
  addTab: (tab: TerminalTab) => void
  removeTab: (id: string) => void
  setActiveTab: (id: string) => void
  updateTab: (id: string, updates: Partial<TerminalTab>) => void
  /** Find tab by ptyId */
  getTabByPtyId: (ptyId: string) => TerminalTab | undefined
}

const recentKey = 'workspace-recent-shells'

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
  restore: (sessions) => set(state => {
    const tabs = [...sessions.filter(session => !state.tabs.some(tab => tab.id === session.id)), ...state.tabs]
    const saved = sessionStorage.getItem(recentKey)?.split(',') ?? []
    const recent = [...new Set([...state.recent, ...saved, ...tabs.map(tab => tab.id).reverse()])]
      .filter(id => tabs.some(tab => tab.id === id))
    const id = recentShell(tabs, recent)?.id ?? recent[0]
    return id ? { tabs, ...activated(id, recent) } : state
  }),
  activeTabId: null,

  addTab: (tab) =>
    set((state) => ({
      tabs: [...state.tabs, tab],
      ...activated(tab.id, state.recent)
    })),

  removeTab: (id) =>
    set((state) => {
      const tabs = state.tabs.filter((t) => t.id !== id)
      const recent = state.recent.filter(key => key !== id)
      const active = state.activeTabId === id
        ? recentShell(tabs, recent)?.id ?? recent[0]
        : state.activeTabId
      return active ? { tabs, ...activated(active, recent) } : { tabs, recent, activeTabId: null }
    }),

  setActiveTab: (id) => set(state => activated(id, state.recent)),

  updateTab: (id, updates) =>
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, ...updates } : t))
    })),

  getTabByPtyId: (ptyId) => get().tabs.find((t) => t.ptyId === ptyId)
}))

// Keep only IDs, scoped to the current renderer window. The main process owns the PTYs.
useTerminalStore.subscribe((state, previous) => {
  if (state.recent !== previous.recent) sessionStorage.setItem(recentKey, state.recent.join(','))
})
