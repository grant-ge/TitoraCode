import type { BrowserProfile } from '../../shared/browser'
import { invoke } from '@tauri-apps/api/core'
import { getLanguage, getT, type TranslationKey } from '../i18n'

const errors: Record<string, TranslationKey> = {
  browser_capacity: 'browser.capacity',
  invalid_region: 'browser.regionError',
  stale_profile: 'profiles.stale',
  missing_node: 'nodes.missing',
  verification_failed: 'nodes.unverified',
  exit_mismatch: 'nodes.mismatch',
  core_missing: 'nodes.failed',
  core_failed: 'nodes.failed',
  storage_error: 'nodes.storage',
  keychain_unavailable: 'nodes.keychain',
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

async function open(url?: string, newWindow = false, profile?: BrowserProfile) {
  try {
    await invoke('browser_open', { url, chinese: getLanguage() === 'zh', ...(newWindow && { newWindow }), ...(profile && { profile }) })
    return { success: true }
  } catch (code) {
    const error = getT()(window.api.platform === 'win32' && code === 'browser_engine'
      ? 'windows.engine' : code === 'browser_proxy' && (window.api.platform !== 'darwin' || !!profile)
      ? 'linux.unavailable' : errors[String(code)] || 'browser.unavailable')
    window.dispatchEvent(new CustomEvent('browser-error', { detail: error }))
    return { error }
  }
}

export const browser = {
  open,
  openEmpty: () => open(),
  newWindow: (profile?: BrowserProfile) => open(undefined, true, profile),
  show: (profile: BrowserProfile) => open(undefined, false, profile),
  instances: () => invoke<string[]>('browser_instances'),
  stop: (id: string) => invoke<void>('browser_stop_instance', { id }),
  remove: (id: string) => invoke<void>('browser_remove_instance', { id }),
  hasWindows: () => invoke<boolean>('browser_has_windows'),
  closeAll: () => invoke<void>('browser_close_all'),
}

// Linux only. Reading the current handler must never change it.
export const defaultBrowser = {
  check: () => invoke<boolean>('browser_default', { set: false }),
  set: () => invoke<boolean>('browser_default', { set: true }),
}
