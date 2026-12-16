import { Channel, invoke } from '@tauri-apps/api/core'
import type { Engine } from '../../shared/terminal'

export interface Inventory {
  current: string | null
  previous: string | null
  installed: string[]
  system: string | null
  systemVersion: string | null
}
export type Change = { kind: 'install'; version?: string }
  | { kind: 'activate'; version: string }
  | { kind: 'system' }
export type Progress = { stage: 'resolving' | 'extracting' | 'verifying' } | { stage: 'downloading'; bytes: number }

export const cliVersions = {
  list: (engine: Engine) => invoke<Inventory>('cli_versions', { engine }),
  change(request: string, engine: Engine, action: Change, report: (progress: Progress) => void) {
    return invoke<void>('cli_change', { request, engine, action, progress: new Channel<Progress>(report) })
  },
  cancel: (request: string) => invoke<void>('cli_cancel_change', { request }),
}
