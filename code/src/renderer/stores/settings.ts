import { create } from 'zustand'

const STORAGE_KEY = 'titora-settings'

type ThemeChoice = 'auto' | 'dark' | 'light'
type LanguageChoice = 'auto' | 'zh' | 'en'
const VALID_THEMES: ThemeChoice[] = ['auto', 'dark', 'light']
const VALID_LANGUAGES: LanguageChoice[] = ['auto', 'zh', 'en']

interface SettingsState {
  fontSize: number
  ideChoice: string
  language: LanguageChoice
  theme: ThemeChoice
  sidebarCollapsed: boolean
  pinnedProjects: string[]
  chatDrawerOpen: boolean

  setFontSize: (v: number) => void
  setIdeChoice: (v: string) => void
  setLanguage: (v: LanguageChoice) => void
  setTheme: (v: ThemeChoice) => void
  setSidebarCollapsed: (v: boolean) => void
  pinProject: (path: string) => void
  unpinProject: (path: string) => void
  setChatDrawerOpen: (v: boolean) => void
  toggleChatDrawer: () => void
}

function loadSettings(): Partial<SettingsState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    }
  } catch { /* ignore */ }
  return {}
}

function persistSettings(state: SettingsState) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      fontSize: state.fontSize,
      ideChoice: state.ideChoice,
      language: state.language,
      theme: state.theme,
      sidebarCollapsed: state.sidebarCollapsed,
      pinnedProjects: state.pinnedProjects,
      chatDrawerOpen: state.chatDrawerOpen,
    }))
  } catch { /* ignore */ }
}

export function resolveTheme(theme: ThemeChoice): 'dark' | 'light' {
  if (theme === 'dark' || theme === 'light') return theme
  return window.matchMedia?.('(prefers-color-scheme: light)').matches ? 'light' : 'dark'
}

export function applyTheme(theme: ThemeChoice) {
  document.documentElement.setAttribute('data-theme', resolveTheme(theme))
}

const saved = loadSettings()
const validatedTheme: ThemeChoice = saved.theme && VALID_THEMES.includes(saved.theme) ? saved.theme : 'auto'
const validatedLanguage: LanguageChoice = saved.language && VALID_LANGUAGES.includes(saved.language) ? saved.language : 'auto'
const validatedFontSize = typeof saved.fontSize === 'number' && saved.fontSize >= 10 && saved.fontSize <= 24 ? saved.fontSize : 14

export const useSettingsStore = create<SettingsState>((set, get) => ({
  fontSize: validatedFontSize,
  ideChoice: typeof saved.ideChoice === 'string' ? saved.ideChoice : 'vscode',
  language: validatedLanguage,
  theme: validatedTheme,
  sidebarCollapsed: typeof saved.sidebarCollapsed === 'boolean' ? saved.sidebarCollapsed : false,
  pinnedProjects: Array.isArray(saved.pinnedProjects) ? saved.pinnedProjects.filter((p: unknown) => typeof p === 'string').slice(0, 10) : [],
  chatDrawerOpen: typeof saved.chatDrawerOpen === 'boolean' ? saved.chatDrawerOpen : false,

  setFontSize: (v) => { set({ fontSize: v }); persistSettings(get()) },
  setIdeChoice: (v) => { set({ ideChoice: v }); persistSettings(get()) },
  setLanguage: (v) => { set({ language: v }); persistSettings(get()) },
  setTheme: (v) => { set({ theme: v }); applyTheme(v); persistSettings(get()) },
  setSidebarCollapsed: (v) => { set({ sidebarCollapsed: v }); persistSettings(get()) },
  setChatDrawerOpen: (v) => { set({ chatDrawerOpen: v }); persistSettings(get()) },
  toggleChatDrawer: () => { set({ chatDrawerOpen: !get().chatDrawerOpen }); persistSettings(get()) },
  pinProject: (path) => {
    const { pinnedProjects } = get()
    if (pinnedProjects.includes(path) || pinnedProjects.length >= 10) return
    set({ pinnedProjects: [...pinnedProjects, path] })
    persistSettings(get())
  },
  unpinProject: (path) => {
    set({ pinnedProjects: get().pinnedProjects.filter(p => p !== path) })
    persistSettings(get())
  },
}))

if (typeof document !== 'undefined') applyTheme(validatedTheme)
