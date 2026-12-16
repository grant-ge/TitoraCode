import type { Engine } from './terminal'

export interface ChatMeta {
  id: string
  title: string
  createdAt: number
  updatedAt: number
  cwd: string
  messageCount: number
  engine: Engine
  claudeSessionId: string | null
  codexThreadId: string | null
}

export type ChatEvent =
  | { kind: 'text'; delta: string }                         // assistant text delta (streaming)
  | { kind: 'user_text'; text: string }                     // user-typed message (full, from history replay)
  | { kind: 'tool_use'; id: string; name: string; input: unknown }
  | { kind: 'tool_result'; toolUseId: string; content: string; isError: boolean }
  | { kind: 'thinking'; delta: string }
  | { kind: 'usage'; inputTokens: number; outputTokens: number }
  | { kind: 'meta'; sessionId?: string; raw?: unknown }

export interface ChatStreamPayload {
  requestId: string
  event: ChatEvent
}

export interface ChatEndPayload {
  requestId: string
  ok: boolean
  error?: string
  claudeSessionId?: string
  codexThreadId?: string
}
