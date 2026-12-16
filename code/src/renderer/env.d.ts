import type { Desktop } from './tauri/entry'

declare global {
  interface Window {
    readonly api: Desktop
  }
}
