import { create } from 'zustand'
import type { Action, Progress, Snapshot } from '../tauri/updates'
import type { TranslationKey } from '../i18n'

const errors: Record<string, TranslationKey> = {
  update_busy: 'release.busy',
  release_missing: 'release.missing',
  invalid_catalog: 'release.invalid',
  release_changed: 'release.changed',
  network_unavailable: 'browser.network',
  install_io: 'versions.storage',
  update_corrupt: 'release.corrupt',
  update_signature: 'release.untrusted',
  update_policy: 'release.untrusted',
  update_open: 'release.openFailed',
  cancelled: 'release.cancelled',
}

interface State {
  snapshot?: Snapshot
  rejected?: string
  pending?: { request: string; action: Action; progress?: Progress }
  message?: TranslationKey
  run: (action: Action) => Promise<void>
  cancel: () => void
}

// Survives closing Settings. A failed check must leave the local recovery
// images available without offering a stale remote download.
export const useUpdates = create<State>((set, get) => ({
  async run(action) {
    const api = window.api.updates
    if (!api || get().pending) return
    const request = crypto.randomUUID()
    set({ pending: { request, action }, message: undefined })
    try {
      const snapshot = await api.run(request, action, progress => {
        if (get().pending?.request === request) set({ pending: { request, action, progress } })
      })
      const message = action.kind === 'open' ? 'release.opened'
        : action.kind === 'download' ? 'release.saved'
        : action.kind === 'check' && !snapshot.catalog?.latest ? 'release.latest' : undefined
      const catalog = action.kind === 'open' ? get().snapshot?.catalog ?? null : snapshot.catalog
      const rejected = get().rejected
      set({
        snapshot: { ...snapshot, catalog }, message, pending: undefined,
        rejected: action.kind === 'download' && action.asset.sha256 === rejected ? undefined : rejected,
      })
    } catch (e) {
      const snapshot = get().snapshot
      set({
        snapshot: snapshot && { ...snapshot, catalog: null },
        rejected: action.kind === 'open' && ['update_corrupt', 'update_signature'].includes(String(e))
          ? action.asset.sha256 : get().rejected,
        message: errors[String(e)] || 'release.failed',
        pending: undefined,
      })
    }
  },
  cancel() {
    const request = get().pending?.request
    if (request) void window.api.updates?.cancel(request).catch(() => {})
  },
}))
