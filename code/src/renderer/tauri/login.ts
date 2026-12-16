import { invoke } from '@tauri-apps/api/core'
import type { Engine } from '../../shared/terminal'
import { getLanguage, getT, type TranslationKey } from '../i18n'

const errors: Record<string, TranslationKey> = {
  cli_missing: 'cli.unavailable',
  login_busy: 'login.busy',
  login_timeout: 'login.timeout',
  cancelled: 'login.cancelled',
  browser_proxy: 'browser.proxy',
  browser_unavailable: 'browser.unavailable',
  network_busy: 'nodes.busy',
  network_unavailable: 'browser.network',
}

export const login = {
  async start(request: string, engine: Engine) {
    try {
      await invoke('cli_login', { request, engine, chinese: getLanguage() === 'zh' })
      return { success: true } as const
    } catch (code) {
      return { success: false, error: getT()(errors[String(code)] || 'login.failed') } as const
    }
  },
  cancel: (request: string) => invoke<void>('cli_cancel_login', { request }),
}
