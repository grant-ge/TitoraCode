import { Channel, invoke } from '@tauri-apps/api/core'

export interface Image {
  version: string
  size: number
  sha256: string
}
export type Action = { kind: 'inspect' | 'check' } | { kind: 'download' | 'open'; asset: Image }
export type Progress = { stage: 'checking' | 'verifying' } | { stage: 'downloading'; bytes: number }
export interface Snapshot {
  current: string
  channel: 'preview' | 'stable'
  cached: Image[]
  catalog: { latest: Image | null; backup: Image | null } | null
}

export const updates = {
  run(request: string, action: Action, report: (progress: Progress) => void) {
    return invoke<Snapshot>('app_release', { request, action, progress: new Channel<Progress>(report) })
  },
  cancel: (request: string) => invoke<void>('cancel_release', { request }),
}
