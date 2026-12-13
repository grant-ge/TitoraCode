import { ipcMain, type BrowserWindow } from 'electron'
import type { ChatManager } from './chat-manager'
import type { ChatStore } from './chat-store'
import { validateChatId, validateDirPath, validateText } from './validators'
import { getEngineHandler } from './engines'

export interface ChatIpcDeps {
  mainWindow: () => BrowserWindow | null
  beforeLaunch?: () => Promise<void>
  store: ChatStore
  manager: ChatManager
  claudeConfigDir: string
  codexConfigDir: string
}

/**
 * Register every `chat:*` IPC handler.
 *
 * Event broadcast channels (main → renderer):
 *   chat:stream       — per-event stream dispatch (wired via ChatManager.onEvent callback)
 *   chat:end          — per-turn end dispatch (wired via ChatManager.onEnd callback)
 *   chat:listChanged  — broadcast whenever the index.json changes (create / update / delete / rename)
 *
 * Call site (main/index.ts) is responsible for:
 *   1. constructing the ChatManager with onEvent/onEnd that call safeSend('chat:stream'|'chat:end', ...)
 *   2. invoking broadcastListChanged from here after each store mutation
 */
export function registerChatIPC(deps: ChatIpcDeps): void {
  const { store, manager, claudeConfigDir } = deps

  const deleting = new Set<string>()
  const broadcastListChanged = () => {
    try {
      deps.mainWindow()?.webContents.send('chat:listChanged')
    } catch {
      // window may be gone
    }
  }

  ipcMain.handle('chat:list', () => {
    return store.list()
  })

  ipcMain.handle('chat:create', async (_event, args?: unknown) => {
    const a = args && typeof args === 'object'
      ? args as { cwd?: unknown; engine?: string }
      : undefined
    let cwd: string | undefined
    if (a && Object.prototype.hasOwnProperty.call(a, 'cwd') && a.cwd !== undefined) {
      validateDirPath(a.cwd)
      cwd = a.cwd
    }
    const engine = a?.engine === 'codex' ? 'codex' : 'claude'
    const meta = await store.create({ cwd, engine })
    broadcastListChanged()
    return meta
  })

  ipcMain.handle('chat:send', async (_event, args: unknown) => {
    const a = args as { chatId?: unknown; text?: unknown }
    validateChatId(a?.chatId)
    validateText(a?.text)
    await deps.beforeLaunch?.()
    if (deleting.has(a.chatId)) throw new Error('chat_deleting')
    return manager.send(a.chatId, a.text)
  })

  ipcMain.handle('chat:cancel', async (_event, args: unknown) => {
    const a = args as { chatId?: unknown }
    validateChatId(a?.chatId)
    manager.cancel(a.chatId)
  })

  ipcMain.handle('chat:loadHistory', async (_event, args: unknown) => {
    const a = args as { chatId?: unknown; before?: number }
    validateChatId(a?.chatId)
    const meta = store.get(a.chatId)
    if (!meta) throw new Error('invalid_chat_id')
    const home = meta.engine === 'codex' ? deps.codexConfigDir : claudeConfigDir
    return getEngineHandler(meta.engine).history(meta, home, a.before)
  })

  ipcMain.handle('chat:rename', async (_event, args: unknown) => {
    const a = args as { chatId?: unknown; title?: unknown }
    validateChatId(a?.chatId)
    const title = typeof a?.title === 'string' ? a.title.slice(0, 200) : ''
    if (!title) throw new Error('invalid_title')
    await store.update(a.chatId, { title })
    broadcastListChanged()
  })

  ipcMain.handle('chat:delete', async (_event, args: unknown) => {
    const a = args as { chatId?: unknown; removeFiles?: unknown }
    validateChatId(a?.chatId)
    const removeFiles = a?.removeFiles !== false // default true per spec §2
    if (deleting.has(a.chatId)) throw new Error('chat_deleting')
    deleting.add(a.chatId)
    try {
      await manager.cancelAndWait(a.chatId)
      await store.delete(a.chatId, { removeFiles })
      broadcastListChanged()
    } finally {
      deleting.delete(a.chatId)
    }
  })
}

/** Tear down all handlers — call on before-quit so tests or reloads don't stack up. */
export function unregisterChatIPC(): void {
  for (const ch of [
    'chat:list', 'chat:create', 'chat:send', 'chat:cancel',
    'chat:loadHistory', 'chat:rename', 'chat:delete',
  ]) {
    ipcMain.removeHandler(ch)
  }
}
