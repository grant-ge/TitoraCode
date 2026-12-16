import { Channel, invoke } from '@tauri-apps/api/core'
import type { ChatEndPayload, ChatStreamPayload, ChatEvent, ChatMeta } from '../../shared/chat'

type HistoryPage = { events: ChatEvent[]; before: number | null; skipped: boolean }
type Packet = { delta: string } | { done: true }

function events<T>() {
  const listeners = new Set<(value: T) => void>()
  return {
    subscribe(callback: (value: T) => void) {
      listeners.add(callback)
      return () => { listeners.delete(callback) }
    },
    emit(value: T) { listeners.forEach(fn => fn(value)) },
  }
}

const stream = events<ChatStreamPayload>()
const end = events<ChatEndPayload>()
const changed = events<void>()

export const chat = {
  list: () => invoke<ChatMeta[]>('chat_list'),
  create: async (cwd: string, engine: ChatMeta['engine']) => {
    const meta = await invoke<ChatMeta>('chat_create', { cwd, engine })
    changed.emit()
    return meta
  },
  loadHistory: (id: string, before?: number) => invoke<HistoryPage>('chat_history', { id, before }),
  rename: async (id: string, title: string) => {
    await invoke('chat_rename', { id, title })
    changed.emit()
  },
  delete: async (id: string) => {
    await invoke('chat_delete', { id })
    changed.emit()
  },
  send: async (id: string, text: string) => {
    const requestId = crypto.randomUUID()
    let finished = false
    const output = new Channel<Packet>(packet => {
      if (finished) return
      if ('delta' in packet) {
        stream.emit({ requestId, event: { kind: 'text', delta: packet.delta } })
      } else {
        finished = true
        end.emit({ requestId, ok: true })
        changed.emit()
      }
    })
    // Register the request in Zustand before native events can arrive.
    void invoke('chat_send', { id, text, output }).catch(error => {
      if (!finished) end.emit({ requestId, ok: false, error: String(error) })
      finished = true
    })
    return { requestId }
  },
  cancel: (id: string) => invoke<void>('chat_cancel', { id }),
  onStream: stream.subscribe,
  onEnd: end.subscribe,
  onListChanged: changed.subscribe,
}
