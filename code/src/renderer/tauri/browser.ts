import { invoke } from '@tauri-apps/api/core'
import { getLanguage, getT, type TranslationKey } from '../i18n'

const errors: Record<string, TranslationKey> = {
  browser_proxy: 'browser.proxy',
  browser_url: 'browser.url',
  browser_limit: 'browser.limit',
  browser_gtk: 'browser.gtk',
  browser_display: 'browser.display',
  browser_profile: 'browser.profile',
  browser_engine: 'browser.engine',
  network_busy: 'nodes.busy',
  network_unavailable: 'browser.network',
}

async function open(url?: string) {
  try {
    await invoke('browser_open', { url, chinese: getLanguage() === 'zh' })
    return { success: true }
  } catch (code) {
    const error = getT()(code === 'browser_proxy' && window.api.platform === 'linux'
      ? 'linux.unavailable' : errors[String(code)] || 'browser.unavailable')
    window.dispatchEvent(new CustomEvent('browser-error', { detail: error }))
    return { error }
  }
}

export const browser = {
  open,
  openEmpty: () => open(),
  hasWindows: () => invoke<boolean>('browser_has_windows'),
  closeAll: () => invoke<void>('browser_close_all'),
}

// Linux only. Reading the current handler must never change it.
export const defaultBrowser = {
  check: () => invoke<boolean>('browser_default', { set: false }),
  set: () => invoke<boolean>('browser_default', { set: true }),
}
