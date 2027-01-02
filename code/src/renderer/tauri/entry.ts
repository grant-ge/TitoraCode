import { reservesShortcut } from '../components/useDismiss'
import { Channel, invoke } from '@tauri-apps/api/core'
import { deviceTunnel, networkBridge } from './network'
import { chat } from './chat'
import { browser, defaultBrowser } from './browser'
import { system } from './desktop'
import { updates } from './updates'
import { cliVersions } from './versions'
import { login } from './login'
import { session } from './session'
import { onEvent } from './events'
import type { CliInfo, CliDiagnostic, Engine, TerminalOptions, TerminalSession } from '../../shared/terminal'

type Preview = { kind: 'text'; text: string; next: number | null }
  | { kind: 'image'; bytes: Uint8Array; mime: string }
  | { kind: 'binary' | 'tooLarge' | 'unavailable' }
type DirectoryPage = { entries: { name: string; path: string; isDirectory: boolean }[]; more: boolean }
type Host = { browserProfiles: boolean; canSetDefaultBrowser: boolean; interrupted: boolean; appUpdates: boolean; cliVersions: boolean; tunnelCapable: boolean; mihomo: boolean; platform: string; homedir: string }
type Exit = { id: string; exitCode: number }

function isDirectory(path: string) {
  return invoke<boolean>('is_directory', { path })
}

function keyboard(handler: (key: string) => boolean) {
  const listener = (e: KeyboardEvent) => {
    if (e.isComposing || e.altKey || e.shiftKey || !(host.platform === 'darwin' ? e.metaKey : e.ctrlKey)) return
    if (e.repeat && e.key.toLowerCase() === 'w') {
      e.preventDefault()
      return
    }
    if (e.defaultPrevented || reservesShortcut(e.key.toLowerCase())) return
    if (handler(e.key.toLowerCase())) {
      e.preventDefault()
      e.stopPropagation()
    }
  }
  window.addEventListener('keydown', listener, true)
  return () => window.removeEventListener('keydown', listener, true)
}

const host = await invoke<Host>('host_info')
const send = (cmd: string, args: Record<string, unknown>) => {
  void invoke(cmd, args).catch(error => console.error(cmd, error))
}
// Rust emits complete UTF-8 frames. Keep any BOM in the terminal stream
// so Rust and xterm always count identical UTF-16 units for flow control.
const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
const exitListeners = new Set<(exit: Exit) => void>()
const pty = {
  create: ({ cwd, engine, resume }: TerminalOptions) => invoke<TerminalSession>('pty_create', { cwd, engine, resume }).catch(error => ({ error: String(error) })),
  sessions: () => invoke<TerminalSession[]>('pty_sessions'),
  cwd: (id: string) => invoke<string | null>('pty_cwd', { id }),
  write: (id: string, data: string) => send('pty_write', { id, data }),
  resize: (id: string, cols: number, rows: number) => send('pty_resize', { id, cols, rows }),
  kill: (id: string) => invoke<void>('pty_kill', { id }),
  killAll: () => invoke<void>('pty_kill_all'),
  subscribe: (id: string, token: string, callback: (data: string) => void) => {
    let active = true
    const output = new Channel<string | ArrayBuffer>(frame => {
      if (active) callback(typeof frame === 'string' ? frame : decoder.decode(frame))
    })
    // Fast CLI failures can exit between creation and React subscribing.
    void invoke<number | null>('pty_attach', { id, token, output }).then(exitCode => {
      if (active && exitCode != null) exitListeners.forEach(fn => fn({ id, exitCode }))
    }).catch(error => console.error('pty_attach', error))
    return () => {
      active = false
      send('pty_detach', { id, token })
    }
  },
  consumed: (id: string, token: string, count: number) => send('pty_consumed', { id, token, count }),
  onExit: (callback: (event: Exit) => void) => {
    exitListeners.add(callback)
    const off = onEvent<Exit>('pty-exit', callback)
    return () => { exitListeners.delete(callback); off() }
  },
}

const imageTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp',
}

const desktop = {
  ...host,
  updates: host.appUpdates ? updates : undefined,
  cliVersions: host.cliVersions ? cliVersions : undefined,
  defaultBrowser: host.canSetDefaultBrowser ? defaultBrowser : undefined,
  browser: ['darwin', 'linux', 'win32'].includes(host.platform) ? browser : undefined,
  ...(host.platform === 'darwin' ? { login, system } : {}),
  ...networkBridge,
  deviceTunnel: host.tunnelCapable ? deviceTunnel : undefined,
  deviceRoute: deviceTunnel,
  pty,
  chat,
  session,
  cli: {
    choose: (engine: Engine, reset: boolean) => invoke<boolean>('cli_choose', { engine, reset }),
    diagnose: (engine: Engine) => invoke<CliDiagnostic>('cli_diagnose', { engine }),
    getInfo: (engine: Engine = 'claude', probe = true) => invoke<CliInfo>('cli_info', { engine, probe }),
  },
  shell: {
    selectDirectory: () => invoke<string | null>('select_directory'),
    openExternal: (url: string) => invoke<void>('open_external', { url }),
    openPath: (path: string) => invoke<void>('open_path', { path }),
    showItemInFolder: (path: string) => invoke<void>('open_path', { path, reveal: true }),
  },
  menu: {
    onNewTab: (callback: () => void) => keyboard(key => {
      if (key !== 't' && key !== 'o') return false
      callback()
      return true
    }),
    onCloseTab: (callback: () => void) => keyboard(key => {
      if (key !== 'w') return false
      callback()
      return true
    }),
    onSwitchTab: (callback: (index: number) => void) => keyboard(key => {
      if (!/^[1-9]$/.test(key)) return false
      callback(Number(key) - 1)
      return true
    }),
    onOpenFolder: (callback: (path: string) => void) => onEvent<{ paths: string[] }>('tauri://drag-drop', async ({ paths }) => {
      for (const path of paths) if (await isDirectory(path)) callback(path)
    }),
  },
  git: { getBranch: (cwd: string) => invoke<string | null>('git_branch', { cwd }).catch(() => null) },
  clipboard: {
    writeText: (text: string) => navigator.clipboard.writeText(text),
    saveImage: (buffer: ArrayBuffer) => invoke<string>('save_image', new Uint8Array(buffer)),
  },
  fs: {
    isDirectory,
    directoryPage: (id: string, path?: string) => invoke<DirectoryPage>('directory_page', { id, path }),
    closeDirectory: (id: string) => send('close_directory', { id }),
    preview: async (path: string, offset = 0): Promise<Preview> => {
      const ext = path.split('.').pop()?.toLowerCase() ?? ''
      if (!Object.hasOwn(imageTypes, ext)) {
        return invoke<Preview>('read_preview', { path, offset })
      }
      try {
        const data = await invoke<ArrayBuffer>('read_image', { path })
        return { kind: 'image', bytes: new Uint8Array(data), mime: imageTypes[ext] }
      } catch (error) {
        return { kind: error === 'tooLarge' || error === 'binary' ? error : 'unavailable' }
      }
    },
  },
  log: { error: console.error },
}

export type Desktop = typeof desktop

// TerminalApp and its stores read host information at module initialization.
Object.defineProperty(window, 'api', { value: desktop })
await import('../main')
