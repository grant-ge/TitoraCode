import { create } from 'zustand'
import type { LoginState, LoginAction } from '../tauri/desktop'

const preference = 'titora-menu-bar'

// AppKit applies both language and visibility in one call. Resolve visibility
// after earlier requests so a language refresh can't undo a pending toggle.
let menuQueue = Promise.resolve()

interface Desktop {
  visible: boolean
  menuFailed: boolean
  menuPending: boolean
  menu: (chinese: boolean, visible?: boolean) => Promise<void>
  login?: LoginState
  pending: boolean
  loginFailed: boolean
  loginItem: (action: LoginAction) => Promise<void>
}

function loadMenu() {
  try { return localStorage.getItem(preference) !== 'off' } catch { return true }
}

export const useDesktop = create<Desktop>((set, get) => ({
  visible: loadMenu(),
  menuFailed: false,
  menuPending: false,
  menu(chinese, requested) {
    const api = window.api.system
    if (!api) return Promise.resolve()
    set({ menuPending: true, menuFailed: false })
    const update = menuQueue.then(async () => {
      const visible = requested ?? get().visible
      try {
        await api.menu(visible, chinese)
        set({ visible, menuFailed: false })
        if (requested !== undefined) localStorage.setItem(preference, visible ? 'on' : 'off')
      } catch {
        set({ menuFailed: true })
      } finally {
        if (menuQueue === update) set({ menuPending: false })
      }
    })
    menuQueue = update
    return update
  },
  pending: false,
  loginFailed: false,
  async loginItem(action) {
    const api = window.api.system
    if (!api || get().pending) return
    set({ pending: true, loginFailed: false })
    try {
      // The user can revoke approval outside the app. Never persist this as a preference.
      const login = await api.loginItem(action)
      set({ login, pending: false })
    } catch {
      set({ loginFailed: true, pending: false })
    }
  },
}))
