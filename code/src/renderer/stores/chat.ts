import { editDraft } from './chatDrafts'
import { create } from 'zustand'
import { getT } from '../i18n'
import type { ChatMeta, ChatEvent, ChatEndPayload } from '../../shared/chat'

export interface RenderMessage {
  id: string
  role: 'user' | 'assistant'
  parts: Array<
    | { kind: 'text'; text: string }
    | { kind: 'tool'; name: string; input: unknown; result?: string; isError?: boolean; toolUseId: string }
    | { kind: 'thinking'; text: string }
  >
}

interface InflightState {
  requestId: string
  streaming: boolean
}

interface ChatState {
  chats: ChatMeta[]
  activeChatId: string | null
  messages: Record<string, RenderMessage[]>
  inflight: Record<string, InflightState>
  historyHead: Record<string, { events: ChatEvent[]; rows: number }>
  historyBefore: Record<string, number | null>
  historySkipped: Record<string, boolean>
  loadEarlier: (id: string) => Promise<void>

  loadChatList: () => Promise<void>
  selectChat: (id: string) => Promise<void>
  send: (chatId: string, text: string) => Promise<void>
  cancel: (chatId: string) => Promise<void>
  rename: (id: string, title: string) => Promise<void>
  delete: (id: string) => Promise<void>

  /** Called by useChatStream — appends an incoming event to the right message. */
  appendEvent: (chatId: string, event: ChatEvent) => void
  /** Called by useChatStream on chat:end — clears inflight and stamps final state. */
  markEnded: (chatId: string, payload: ChatEndPayload) => void
  /** Map a requestId to the chat it belongs to (inflight lookup). */
  findChatByRequestId: (requestId: string) => string | null
}

function uuid(): string {
  return crypto.randomUUID()
}

function errorMessageFor(code: string | undefined): string {
  switch (code) {
    case 'cancelled': return '✋ Cancelled.'
    case 'output_too_large': return 'CLI output exceeded the maximum event size.'
    case 'timeout':   return '⏱ Response timed out. Try again.'
    case 'cli_missing': return 'CLI not found. Check your local installation and PATH.'
    case 'claude_failed': return 'Claude Code failed. Run claude in a terminal to check login and project access.'
    case 'codex_failed': return 'Codex failed. Run codex in a terminal to check login and project access.'
    case 'storage_error': return 'Could not save the conversation. Check disk space and permissions.'
    case 'chat_full': return 'Local transcript limit reached. Start a new conversation.'
    case 'network_unavailable': return getT()('chat.networkUnavailable')
    case 'session_changed': return getT()('chat.sessionChanged')
    case 'chat_corrupt': return getT()('chat.unreadable')
    case 'session_missing': return 'The CLI did not return a session ID. Start a new conversation.'
    case 'dir_not_found': return 'The project folder is no longer available.'
    case 'codex_not_logged_in': return '🔐 Codex is not logged in. Open a terminal and run `codex login --device-auth`, then try again.'
    case 'busy':      return '⚠️ A turn is already running for this chat.'
    case 'too_many_concurrent_chats': return '⚠️ Too many concurrent chats running. Cancel one and try again.'
    case 'spawn_failed': return '⚠️ Failed to start the CLI. Check logs.'
    default: return `⚠️ Error: ${code ?? 'unknown'}`
  }
}

function pushAssistantPart(
  messages: RenderMessage[],
  part: RenderMessage['parts'][number],
): RenderMessage[] {
  const last = messages[messages.length - 1]
  if (last && last.role === 'assistant') {
    return [
      ...messages.slice(0, -1),
      { ...last, parts: [...last.parts, part] },
    ]
  }
  return [...messages, { id: uuid(), role: 'assistant', parts: [part] }]
}

function mergeTextDelta(messages: RenderMessage[], delta: string): RenderMessage[] {
  const last = messages[messages.length - 1]
  if (!last || last.role !== 'assistant') {
    return [...messages, { id: uuid(), role: 'assistant', parts: [{ kind: 'text', text: delta }] }]
  }
  const lastPart = last.parts[last.parts.length - 1]
  if (lastPart?.kind === 'text') {
    const updatedPart = { ...lastPart, text: lastPart.text + delta }
    return [
      ...messages.slice(0, -1),
      { ...last, parts: [...last.parts.slice(0, -1), updatedPart] },
    ]
  }
  return pushAssistantPart(messages, { kind: 'text', text: delta })
}

// Keep active, streaming and pending turns pinned. Only evict reloadable history.
const sending = new Set<string>()
const recent = new Map<string, number>()
let order = 0
let listRequest = 0

// The store replaces arrays on every edit. Reuse the size of unchanged
// transcripts without retaining them after eviction.
const weights = new WeakMap<RenderMessage[], { head: ChatState['historyHead'][string] | undefined; bytes: number }>()
function historySize(s: ChatState, id: string) {
  const messages = s.messages[id]
  const head = s.historyHead[id]
  const cached = weights.get(messages)
  if (cached && cached.head === head) return cached.bytes
  const bytes = JSON.stringify([messages, head]).length * 2
  weights.set(messages, { head, bytes })
  return bytes
}

function trimHistory(s: ChatState, id: string | null): Partial<ChatState> {
  for (const key of recent.keys()) if (!s.messages[key] && key !== id) recent.delete(key)
  if (id) recent.set(id, ++order)
  const result = { messages: { ...s.messages }, historyBefore: { ...s.historyBefore },
    historyHead: { ...s.historyHead }, historySkipped: { ...s.historySkipped } }
  let remaining = 8 * 1024 * 1024
  let slots = 8
  for (const key of Object.keys(s.messages).sort((a, b) => (recent.get(b) ?? 0) - (recent.get(a) ?? 0))) {
    if (key === id || s.inflight[key] || sending.has(key)) continue
    const size = slots > 0 ? historySize(s, key) : Infinity
    if (slots > 0 && remaining >= size) {
      slots--
      remaining -= size
      continue
    }
    recent.delete(key)
    for (const cache of Object.values(result)) delete cache[key]
  }
  return result
}

export const useChatStore = create<ChatState>((set, get) => ({
  chats: [],
  activeChatId: null,
  messages: {},
  inflight: {},
  historyHead: {},
  historyBefore: {},
  historySkipped: {},

  loadChatList: async () => {
    const request = ++listRequest
    const chats = await window.api.chat.list()
    if (request !== listRequest) return
    // Skip update if the list hasn't changed — prevents unnecessary sidebar
    // re-renders on every chat:listChanged broadcast.
    const prev = get().chats
    if (prev.length === chats.length && prev.every((c, i) => c.id === chats[i].id && c.updatedAt === chats[i].updatedAt)) {
      return
    }
    set({ chats })
  },

  selectChat: async (id) => {
    set(s => ({ ...trimHistory(s, id), activeChatId: id }))
    if (!get().messages[id]) {
      try {
        await get().loadEarlier(id)
      } catch {
        const current = get()
        if (current.activeChatId !== id || current.messages[id] || !current.chats.some(chat => chat.id === id)) return
        set(s => ({
          messages: { ...s.messages, [id]: [{ id: uuid(), role: 'assistant', parts: [
            { kind: 'text', text: getT()('chat.unreadable') },
          ] }] },
        }))
      }
    }
  },

  loadEarlier: async (id) => {
    const before = get().historyBefore[id]
    if (before === null) return
    const page = await window.api.chat.loadHistory(id, before)
    set(s => {
      if (s.historyBefore[id] !== before || !s.chats.some(chat => chat.id === id)) return s
      // A late page must not recreate an evicted conversation or bypass
      // the cache limit after the user has switched projects.
      if (s.activeChatId !== id && !s.messages[id]) return s
      // A page can start halfway through a tool call. Rebuild that first turn
      // with its preceding events while preserving newer and live messages.
      const head = s.historyHead[id]
      const events = [...page.events, ...(head?.events ?? [])].filter(e => e.kind !== 'meta' && e.kind !== 'usage')
      const rebuilt = renderHistory(events)
      const firstUser = events.findIndex(e => e.kind === 'user_text')
      const prefix = page.before === null ? [] : events.slice(0, firstUser < 0 ? events.length : firstUser)
      const loaded = {
        messages: { ...s.messages, [id]: [...rebuilt, ...(s.messages[id] ?? []).slice(head?.rows ?? 0)] },
        historyHead: { ...s.historyHead, [id]: { events: prefix, rows: prefix.length && rebuilt[0]?.role === 'assistant' ? 1 : 0 } },
        historyBefore: { ...s.historyBefore, [id]: page.before },
        historySkipped: { ...s.historySkipped, [id]: page.skipped || s.historySkipped[id] },
      }
      return s.activeChatId === id ? loaded : trimHistory({ ...s, ...loaded }, s.activeChatId)
    })
  },

  send: async (chatId, text) => {
    if (sending.has(chatId) || get().inflight[chatId]) throw new Error('busy')
    sending.add(chatId)
    // Optimistically add the user bubble
    const prevMessages = get().messages[chatId] ?? []
    set((s) => ({
      messages: {
        ...s.messages,
        [chatId]: [
          ...(s.messages[chatId] ?? []),
          { id: uuid(), role: 'user', parts: [{ kind: 'text', text }] },
        ],
      },
    }))
    try {
      const { requestId } = await window.api.chat.send(chatId, text)
      set((s) => ({ inflight: { ...s.inflight, [chatId]: { requestId, streaming: true } } }))
    } catch (err) {
      // Rollback the optimistic user message on failure
      set((s) => ({ messages: { ...s.messages, [chatId]: prevMessages } }))
      throw err
    } finally { sending.delete(chatId) }
  },

  cancel: async (chatId) => {
    await window.api.chat.cancel(chatId)
  },

  rename: async (id, title) => {
    await window.api.chat.rename(id, title)
    // chat:listChanged hook will re-fetch the list
  },

  delete: async (id) => {
    await window.api.chat.delete(id)
    editDraft(id, '')
    recent.delete(id)
    set((s) => {
      const { [id]: _removedMessages, ...restMessages } = s.messages
      const { [id]: _removedInflight, ...restInflight } = s.inflight
      const { [id]: _head, ...historyHead } = s.historyHead
      const { [id]: _cursor, ...historyBefore } = s.historyBefore
      const { [id]: _skipped, ...historySkipped } = s.historySkipped
      return {
        historyHead, historyBefore, historySkipped,
        activeChatId: s.activeChatId === id ? null : s.activeChatId,
        messages: restMessages,
        inflight: restInflight,
      }
    })
  },

  appendEvent: (chatId, event) => {
    set((s) => {
      const cur = s.messages[chatId] ?? []
      const next = applyEventCopying(cur, event)
      return next === cur ? s : { messages: { ...s.messages, [chatId]: next } }
    })
  },

  markEnded: (chatId, payload) => {
    set((s) => {
      const { [chatId]: _, ...rest } = s.inflight
      if (payload.ok) {
        return { inflight: rest }
      }
      // Inject a visible error message so the user knows the turn failed
      const errorText = errorMessageFor(payload.error)
      const existing = s.messages[chatId] ?? []
      const withError: RenderMessage[] = [
        ...existing,
        { id: uuid(), role: 'assistant', parts: [{ kind: 'text', text: errorText }] },
      ]
      return { inflight: rest, messages: { ...s.messages, [chatId]: withError } }
    })
    set(s => trimHistory(s, s.activeChatId))
  },

  findChatByRequestId: (requestId) => {
    const inflight = get().inflight
    for (const [chatId, info] of Object.entries(inflight)) {
      if (info.requestId === requestId) return chatId
    }
    return null
  },
}))

/** Pure: apply one ChatEvent and return the (possibly new) message array. */
function applyEventCopying(messages: RenderMessage[], ev: ChatEvent): RenderMessage[] {
  switch (ev.kind) {
    case 'text':
      return mergeTextDelta(messages, ev.delta)
    case 'user_text':
      return [...messages, { id: uuid(), role: 'user', parts: [{ kind: 'text', text: ev.text }] }]
    case 'thinking':
      return pushAssistantPart(messages, { kind: 'thinking', text: ev.delta })
    case 'tool_use':
      return pushAssistantPart(messages, {
        kind: 'tool',
        name: ev.name,
        input: ev.input,
        toolUseId: ev.id,
      })
    case 'tool_result': {
      // Find the assistant tool part matching this toolUseId and fill result
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]
        if (m.role !== 'assistant') continue
        for (let j = m.parts.length - 1; j >= 0; j--) {
          const p = m.parts[j]
          if (p.kind === 'tool' && p.toolUseId === ev.toolUseId && p.result === undefined) {
            const updated: RenderMessage = {
              ...m,
              parts: [
                ...m.parts.slice(0, j),
                { ...p, result: ev.content, isError: ev.isError },
                ...m.parts.slice(j + 1),
              ],
            }
            return [...messages.slice(0, i), updated, ...messages.slice(i + 1)]
          }
        }
      }
      return messages
    }
    case 'usage':
    case 'meta':
    default:
      return messages
  }
}

function renderHistory(events: ChatEvent[]): RenderMessage[] {
  const messages: RenderMessage[] = []
  const tools = new Map<string, Extract<RenderMessage['parts'][number], { kind: 'tool' }>>()
  for (const event of events) {
    if (event.kind === 'user_text') {
      messages.push({ id: uuid(), role: 'user', parts: [{ kind: 'text', text: event.text }] })
      continue
    }
    if (event.kind === 'tool_result') {
      const tool = tools.get(event.toolUseId)
      if (tool) { tool.result = event.content; tool.isError = event.isError }
      continue
    }
    if (event.kind === 'meta' || event.kind === 'usage') continue
    let row = messages[messages.length - 1]
    if (!row || row.role !== 'assistant') {
      row = { id: uuid(), role: 'assistant', parts: [] }
      messages.push(row)
    }
    if (event.kind === 'tool_use') {
      const tool = { kind: 'tool' as const, toolUseId: event.id, name: event.name, input: event.input }
      tools.set(event.id, tool)
      row.parts.push(tool)
    } else {
      const last = row.parts[row.parts.length - 1]
      if (event.kind === 'text' && last?.kind === 'text') last.text += event.delta
      else row.parts.push({ kind: event.kind, text: event.delta })
    }
  }
  return messages
}
