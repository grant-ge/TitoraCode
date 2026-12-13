import type { ResourceSnapshot, TerminalOptions, TerminalResult, TerminalSession } from '../shared/terminal'
import type { DetectionSettings } from '../shared/detection'
import type { Preview } from '../main/workspace-files'
import type { NetworkEnvironment, NetworkProfile } from '../shared/network'
import { contextBridge, ipcRenderer, webUtils } from 'electron'

// Platform info passed via additionalArguments from main process (avoids requiring sandbox: false)
const args = process.argv
const platform = args.find(a => a.startsWith('--platform='))?.split('=')[1] || process.platform
const homedir = args.find(a => a.startsWith('--homedir='))?.split('=')[1] || ''

const api = {
  diagnostics: {
    resources: (): Promise<ResourceSnapshot> => ipcRenderer.invoke('diagnostics:resources'),
  },
  platform,
  homedir,

  cli: {
    bundled: args.includes('--bundled-clis'),
    getInfo: (engine?: 'claude' | 'codex') => ipcRenderer.invoke('cli:getInfo', engine) as Promise<{
      installed: boolean; path: string; version: string | null; engine: 'claude' | 'codex'
    }>,
    install: (engine?: 'claude' | 'codex') => ipcRenderer.invoke('cli:install', engine) as Promise<{
      success: boolean; error?: string
    }>,
    listVersions: (engine?: 'claude' | 'codex') => ipcRenderer.invoke('cli:listVersions', engine) as Promise<string[]>,
    installVersion: (version: string, engine?: 'claude' | 'codex') => ipcRenderer.invoke('cli:installVersion', version, engine) as Promise<{
      success: boolean; error?: string
    }>,
    onInstallProgress: (callback: (event: { step: string; progress: number; engine?: 'claude' | 'codex' }) => void) => {
      const listener = (_: unknown, event: { step: string; progress: number; engine?: 'claude' | 'codex' }) => callback(event)
      ipcRenderer.on('cli:installProgress', listener)
      return () => ipcRenderer.removeListener('cli:installProgress', listener)
    }
  },

  tools: {
    getInfo: () => ipcRenderer.invoke('tools:getInfo'),
    isAllInstalled: () => ipcRenderer.invoke('tools:isAllInstalled') as Promise<boolean>,
    install: () => ipcRenderer.invoke('tools:install') as Promise<{
      success: boolean; error?: string
    }>,
    onInstallProgress: (callback: (event: { step: string; progress: number }) => void) => {
      const listener = (_: unknown, event: { step: string; progress: number }) => callback(event)
      ipcRenderer.on('tools:installProgress', listener)
      return () => ipcRenderer.removeListener('tools:installProgress', listener)
    }
  },

  network: {
    detection: (settings: DetectionSettings) =>
      ipcRenderer.invoke('network:detection', settings) as Promise<{ success: boolean; error?: string }>,
    refresh: (details = false) => ipcRenderer.invoke('network:refresh', details) as Promise<void>,
    state: () => ipcRenderer.invoke('network:state') as Promise<NetworkEnvironment>,
    cancel: () => ipcRenderer.invoke('network:cancel') as Promise<{ success: boolean; error?: string }>,
    lastGood: () => ipcRenderer.invoke('network:lastGood') as Promise<NetworkProfile | null>,
    profile: () => ipcRenderer.invoke('network:profile') as Promise<NetworkProfile | null>,
    save: (profile: NetworkProfile) => ipcRenderer.invoke('network:save', profile) as Promise<{ success: boolean; error?: string }>,
    enable: (profile: NetworkProfile) => ipcRenderer.invoke('network:enable', profile) as Promise<{ success: boolean; error?: string }>,
    onChange: (callback: (state: NetworkEnvironment) => void) => {
      const listener = (_event: unknown, state: NetworkEnvironment) => callback(state)
      ipcRenderer.on('network:changed', listener)
      return () => ipcRenderer.removeListener('network:changed', listener)
    },
  },

  pty: {
    cwd: (id: string) => ipcRenderer.invoke('pty:cwd', id) as Promise<string | null>,
    create: (options: TerminalOptions): Promise<TerminalResult> =>
      ipcRenderer.invoke('pty:create', options),
    write: (id: string, data: string) =>
      ipcRenderer.send('pty:write', { id, data }),
    resize: (id: string, cols: number, rows: number) =>
      ipcRenderer.send('pty:resize', { id, cols, rows }),
    kill: (id: string) =>
      ipcRenderer.send('pty:kill', { id }),
    killAll: () =>
      ipcRenderer.invoke('pty:killAll'),
    sessions: (): Promise<TerminalSession[]> => ipcRenderer.invoke('pty:sessions'),
    subscribe: (id: string, token: string, callback: (data: string) => void) => {
      const listener = (_: unknown, event: { token: string; data: string }) => {
        if (event.token === token) callback(event.data)
      }
      const channel = 'pty:data:' + id
      ipcRenderer.on(channel, listener)
      ipcRenderer.send('pty:attach', id, token)
      return () => {
        ipcRenderer.removeListener(channel, listener)
        ipcRenderer.send('pty:detach', id, token)
      }
    },
    consumed: (id: string, token: string, count: number) => ipcRenderer.send('pty:consumed', id, token, count),
    onExit: (callback: (event: { id: string; exitCode: number }) => void) => {
      const listener = (_: unknown, event: { id: string; exitCode: number }) => callback(event)
      ipcRenderer.on('pty:exit', listener)
      return () => ipcRenderer.removeListener('pty:exit', listener)
    },
    onActivity: (callback: (event: { id: string; type: string; payload?: string }) => void) => {
      const listener = (_: unknown, event: { id: string; type: string; payload?: string }) => callback(event)
      ipcRenderer.on('pty:activity', listener)
      return () => { ipcRenderer.removeListener('pty:activity', listener) }
    }
  },

  shell: {
    openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
    openPath: (path: string) => ipcRenderer.invoke('shell:openPath', path),
    showItemInFolder: (path: string) => ipcRenderer.invoke('shell:showItemInFolder', path),
    selectDirectory: () => ipcRenderer.invoke('shell:selectDirectory') as Promise<string | null>
  },

  menu: {
    onNewTab: (callback: () => void) => {
      const listener = () => callback()
      ipcRenderer.on('app:newTab', listener)
      return () => ipcRenderer.removeListener('app:newTab', listener)
    },
    onCloseTab: (callback: () => void) => {
      const listener = () => callback()
      ipcRenderer.on('app:closeTab', listener)
      return () => ipcRenderer.removeListener('app:closeTab', listener)
    },
    onSwitchTab: (callback: (index: number) => void) => {
      const listener = (_: unknown, index: number) => callback(index)
      ipcRenderer.on('app:switchTab', listener)
      return () => ipcRenderer.removeListener('app:switchTab', listener)
    },
    onOpenFolder: (callback: (path: string) => void) => {
      const listener = (_: unknown, path: string) => callback(path)
      ipcRenderer.on('app:openFolder', listener)
      return () => ipcRenderer.removeListener('app:openFolder', listener)
    }
  },

  log: {
    error: (message: string, stack?: string) =>
      ipcRenderer.send('log:error', { message, stack }),
    uploadFile: () => ipcRenderer.invoke('logs:uploadFile') as Promise<{
      success: boolean; error?: string
    }>
  },

  appUpdate: {
    check: () => ipcRenderer.invoke('appUpdate:check'),
    download: () => ipcRenderer.invoke('appUpdate:download'),
    install: () => ipcRenderer.invoke('appUpdate:install'),
    onStatus: (callback: (status: {
      type: 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error'
      version?: string; percent?: number; message?: string
    }) => void) => {
      const listener = (_: unknown, status: {
        type: string; version?: string; percent?: number; message?: string
      }) => callback(status as any)
      ipcRenderer.on('appUpdate:status', listener)
      return () => ipcRenderer.removeListener('appUpdate:status', listener)
    }
  },

  analytics: {
    track: (event: string, props?: Record<string, unknown>) =>
      ipcRenderer.send('analytics:track', { event, props })
  },

  tun: {
    getInfo: () => ipcRenderer.invoke('tun:getInfo') as Promise<{
      mode: string; tunRunning: boolean; installed: boolean; lastError: string | null
      internetReachable: boolean | null; latencyMs: number | null
    }>,
    reconnect: (manual = false) => ipcRenderer.invoke('tun:reconnect', manual) as Promise<{ success: boolean; error?: string }>,
    stop: () => ipcRenderer.invoke('tun:stop') as Promise<{ success: boolean; error?: string }>,
    testConnectivity: (exitIp?: string, manual = false) => ipcRenderer.invoke('tun:testConnectivity', exitIp, manual) as Promise<{ success: boolean; latency?: number; error?: string; actualIp?: string }>,
    recentActivity: (windowMs?: number) => ipcRenderer.invoke('tun:recentActivity', windowMs) as Promise<{ successes: number; failures: number }>,
    diagnostics: () => ipcRenderer.invoke('tun:diagnostics') as Promise<Record<string, unknown>>,
    onInstallProgress: (callback: (event: { step: string; pct: number }) => void) => {
      const listener = (_: unknown, event: { step: string; pct: number }) => callback(event)
      ipcRenderer.on('tun:installProgress', listener)
      return () => { ipcRenderer.removeListener('tun:installProgress', listener) }
    },
    onInterfaceAlert: (callback: (event: { interfaces: string[] }) => void) => {
      const listener = (_: unknown, event: { interfaces: string[] }) => callback(event)
      ipcRenderer.on('tun:interfaceAlert', listener)
      return () => ipcRenderer.removeListener('tun:interfaceAlert', listener)
    },
    onStatusUpdate: (callback: (update: {
      tunRunning: boolean
      latencyMs: number | null
      actualIp: string | null
      expectedIp: string | null
      error: string | null
      lastTestAt: number | null
    }) => void) => {
      const listener = (_: unknown, update: Parameters<typeof callback>[0]) => callback(update)
      ipcRenderer.on('tun:statusUpdate', listener)
      return () => ipcRenderer.removeListener('tun:statusUpdate', listener)
    },
  },

  helper: {
    getStatus: () => ipcRenderer.invoke('helper:status') as Promise<{
      installed: boolean; running: boolean; version: string | null; platform?: string
    }>,
    install: () => ipcRenderer.invoke('helper:install') as Promise<{ success: boolean; error?: string }>,
    uninstall: () => ipcRenderer.invoke('helper:uninstall') as Promise<{ success: boolean; error?: string }>,
  },

  browser: {
    hasWindows: () => ipcRenderer.invoke('browser:hasWindows') as Promise<boolean>,
    open: (url: string) => ipcRenderer.invoke('browser:open', url) as Promise<{ success?: boolean; error?: string }>,
    closeAll: () => ipcRenderer.invoke('browser:closeAll'),
    openEmpty: () => ipcRenderer.invoke('browser:openEmpty') as Promise<{ success?: boolean; error?: string }>,
  },

  clipboard: {
    writeText: (text: string) => ipcRenderer.invoke('clipboard:writeText', text),
    saveImage: (buffer: ArrayBuffer) => ipcRenderer.invoke('clipboard:saveImage', buffer) as Promise<string>,
    getImageSize: (filepath: string) => ipcRenderer.invoke('clipboard:getImageSize', filepath) as Promise<{ size: number }>,
  },

  window: {
    minimize: () => ipcRenderer.send('window:minimize'),
    maximize: () => ipcRenderer.send('window:maximize'),
    close: () => ipcRenderer.send('window:close'),
  },

  app: {
    getVersion: () => ipcRenderer.invoke('app:getVersion') as Promise<string>,
    isFocused: () => ipcRenderer.invoke('app:isFocused') as Promise<boolean>
  },

  session: {
    list: () => ipcRenderer.invoke('session:list') as Promise<Array<{
      id: string; cwd: string; title: string; createdAt: number; closedAt?: number; size: number
    }>>,
    page: (id: string, offset: number, end?: number) =>
      ipcRenderer.invoke('session:page', id, offset, end) as Promise<{ bytes: Uint8Array; end: number } | null>,
    delete: (id: string) => ipcRenderer.invoke('session:delete', id),
    search: (query: string) => ipcRenderer.invoke('session:search', query) as Promise<Array<{
      id: string; matches: string[]
    }>>,
    clearAll: () => ipcRenderer.invoke('session:clearAll'),
  },

  getPathForFile: (file: File) => webUtils.getPathForFile(file),

  fs: {
    isDirectory: (path: string) => ipcRenderer.invoke('fs:isDirectory', path) as Promise<boolean>,
    exists: (path: string) => ipcRenderer.invoke('fs:exists', path) as Promise<boolean>,
    preview: (path: string, id: string, offset?: number) => ipcRenderer.invoke('fs:preview', path, id, offset) as Promise<Preview>,
    cancelPreview: (id: string) => ipcRenderer.send('fs:cancelPreview', id),
    directoryPage: (id: string, path?: string) => ipcRenderer.invoke('fs:directoryPage', id, path) as Promise<{
      entries: { name: string; path: string; isDirectory: boolean }[]; more: boolean
    }>,
    closeDirectory: (id: string) => ipcRenderer.send('fs:closeDirectory', id),
  },

  git: {
    getBranch: (cwd: string) => ipcRenderer.invoke('git:getBranch', cwd) as Promise<string | null>
  },

  notification: {
    show: (title: string, body: string) => ipcRenderer.invoke('notification:show', { title, body }),
    onShouldShow: (callback: (event: { id: string; type: string }) => void) => {
      const listener = (_: unknown, event: { id: string; type: string }) => callback(event)
      ipcRenderer.on('notification:shouldShow', listener)
      return () => { ipcRenderer.removeListener('notification:shouldShow', listener) }
    }
  },

  power: {
    onSleepInhibitChange: (callback: (active: boolean) => void) => {
      const listener = (_: unknown, active: boolean) => callback(active)
      ipcRenderer.on('power:sleepInhibitChange', listener)
      return () => { ipcRenderer.removeListener('power:sleepInhibitChange', listener) }
    },
    setSleepInhibitorEnabled: (enabled: boolean) =>
      ipcRenderer.send('power:setSleepInhibitorEnabled', enabled)
  },

  stats: {
    getSummary: () => ipcRenderer.invoke('stats:getSummary') as Promise<{
      todayTokens: number; todaySessionCount: number
      avgPingMs: number | null; avgTtfbMs: number | null
      storageBytes: number
    }>,
    getEvents: () => ipcRenderer.invoke('stats:getEvents') as Promise<Array<{
      ts: number; event: string; detail?: string
    }>>,
    getSessions: () => ipcRenderer.invoke('stats:getSessions') as Promise<Array<{
      ts: number; sessionId: string; cwd: string; duration: number
      inputTokens?: number; outputTokens?: number; totalTokens?: number
      cost?: string; avgLatency?: number
    }>>,
    getLatency: () => ipcRenderer.invoke('stats:getLatency') as Promise<Array<{
      ts: number; type: 'ping' | 'ttfb'; ms: number; target?: string
    }>>,
    getSystemLog: () => ipcRenderer.invoke('stats:getSystemLog') as Promise<string>,
    getStorageSize: () => ipcRenderer.invoke('stats:getStorageSize') as Promise<number>,
    clear: () => ipcRenderer.invoke('stats:clear') as Promise<{ success: boolean }>,
  },

  chat: {
    list: () => ipcRenderer.invoke('chat:list') as Promise<Array<{
      id: string; title: string; createdAt: number; updatedAt: number;
      cwd: string; mountedDirs: string[]; claudeSessionId: string | null;
      cliVersion: string; messageCount: number; starred: boolean;
      engine?: 'claude' | 'codex'
    }>>,
    create: (cwd?: string, engine?: 'claude' | 'codex') => {
      const args = (cwd || engine) ? { cwd, engine } : undefined
      return ipcRenderer.invoke('chat:create', args) as Promise<{
        id: string; title: string; createdAt: number; updatedAt: number;
        cwd: string; mountedDirs: string[]; claudeSessionId: string | null;
        cliVersion: string; messageCount: number; starred: boolean;
        engine?: 'claude' | 'codex'
      }>
    },
    send: (chatId: string, text: string) =>
      ipcRenderer.invoke('chat:send', { chatId, text }) as Promise<{ requestId: string }>,
    cancel: (chatId: string) =>
      ipcRenderer.invoke('chat:cancel', { chatId }) as Promise<void>,
    loadHistory: (chatId: string, before?: number) =>
      ipcRenderer.invoke('chat:loadHistory', { chatId, before }) as Promise<{
        events: import('../main/chat/chat-types').ChatEvent[]; before: number | null; skipped: boolean
      }>,
    rename: (chatId: string, title: string) =>
      ipcRenderer.invoke('chat:rename', { chatId, title }) as Promise<void>,
    delete: (chatId: string, removeFiles = true) =>
      ipcRenderer.invoke('chat:delete', { chatId, removeFiles }) as Promise<void>,
    onStream: (cb: (p: { requestId: string; event: unknown }) => void) => {
      const listener = (_: unknown, p: { requestId: string; event: unknown }) => cb(p)
      ipcRenderer.on('chat:stream', listener)
      return () => ipcRenderer.removeListener('chat:stream', listener)
    },
    onEnd: (cb: (p: { requestId: string; ok: boolean; error?: string; claudeSessionId?: string }) => void) => {
      const listener = (_: unknown, p: { requestId: string; ok: boolean; error?: string; claudeSessionId?: string }) => cb(p)
      ipcRenderer.on('chat:end', listener)
      return () => ipcRenderer.removeListener('chat:end', listener)
    },
    onListChanged: (cb: () => void) => {
      const listener = () => cb()
      ipcRenderer.on('chat:listChanged', listener)
      return () => ipcRenderer.removeListener('chat:listChanged', listener)
    },
  },
}

contextBridge.exposeInMainWorld('api', api)

export type ElectronAPI = typeof api
