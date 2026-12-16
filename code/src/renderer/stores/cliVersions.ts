import { create } from 'zustand'
import type { Engine } from '../../shared/terminal'
import type { Change, Progress } from '../tauri/versions'
import type { TranslationKey } from '../i18n'

const errors: Record<string, TranslationKey> = {
  install_busy: 'versions.busy',
  install_io: 'versions.storage',
  download_failed: 'versions.downloadFailed',
  network_unavailable: 'browser.network',
  invalid_version: 'versions.invalid',
  invalid_signature: 'versions.untrusted',
  invalid_checksum: 'versions.untrusted',
  invalid_release: 'versions.untrusted',
  probe_failed: 'versions.probeFailed',
  cancelled: 'versions.cancelled',
}

interface State {
  revision: number
  pending?: { engine: Engine; request: string } & Progress
  result?: { engine: Engine; error?: TranslationKey }
  run: (engine: Engine, action: Change) => Promise<void>
  cancel: () => Promise<void>
}

// Own the operation outside Settings so closing and reopening the panel
// preserves progress, including the request id used to cancel it.
export const useCliVersions = create<State>((set, get) => ({
  revision: 0,
  async run(engine, action) {
    const api = window.api.cliVersions
    if (!api || get().pending) return
    const request = crypto.randomUUID()
    set({ pending: { request, engine, stage: 'resolving' }, result: undefined })
    try {
      await api.change(request, engine, action, progress => {
        if (get().pending?.request === request) set({ pending: { request, engine, ...progress } })
      })
      set(state => ({ pending: undefined, result: { engine }, revision: state.revision + 1 }))
    } catch (e) {
      set({ pending: undefined, result: { engine, error: errors[String(e)] || 'versions.failed' } })
    }
  },
  async cancel() {
    const request = get().pending?.request
    if (request) await window.api.cliVersions?.cancel(request).catch(() => {})
  },
}))
