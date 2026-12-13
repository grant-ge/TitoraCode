import type { EngineHandler } from './types'
import type { ChatEvent, ChatMeta } from '../chat-types'

import { join } from 'path'
import { existsSync } from 'fs'
import { homedir } from 'os'
import { opendir } from 'fs/promises'
import { readHistoryPage } from '../history-loader'

function threadId(meta: ChatMeta) {
  const id = meta.codexThreadId ?? meta.claudeSessionId
  return id && /^[a-zA-Z0-9_-]+$/.test(id) ? id : null
}

function historyEvent(raw: unknown): ChatEvent[] {
  const row = raw as { type?: string; payload?: { type?: string; message?: string } }
  const payload = row?.payload
  if (row?.type !== 'event_msg' || typeof payload?.message !== 'string') return []
  if (payload.type === 'user_message') return [{ kind: 'user_text', text: payload.message }]
  if (payload.type === 'agent_message') return [{ kind: 'text', delta: payload.message }]
  return []
}

export const codexEngine: EngineHandler = {
  preflight(env) {
    const home = env.CODEX_HOME || join(homedir(), '.codex')
    if (!existsSync(join(home, 'auth.json'))) throw new Error('codex_not_logged_in')
  },
  session: threadId,
  sessionField: 'codexThreadId',
  async history(meta, home, before) {
    const id = threadId(meta)
    const empty = { events: [], before: null, skipped: false }
    if (!id) return empty
    // Native rollout paths follow the thread's start day. UUIDv7 embeds
    // the timestamp. Include adjacent days for time-zone changes.
    const start = /^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(id)
      ? parseInt(id.slice(0, 13).replace('-', ''), 16) : meta.createdAt
    for (const delta of [0, -1, 1]) {
      const day = new Date(start + delta * 86400000).toISOString().slice(0, 10).split('-')
      const directory = join(home, 'sessions', ...day)
      const entries = await opendir(directory).catch(() => null)
      if (!entries) continue
      for await (const entry of entries) {
        if (entry.isFile() && entry.name.startsWith('rollout-') && entry.name.endsWith('-' + id + '.jsonl')) {
          return readHistoryPage(join(directory, entry.name), historyEvent, before)
        }
      }
    }
    return empty
  },
  buildArgs({ meta, text }) {
    const args = ['exec', '--json', '--sandbox', 'workspace-write', '--skip-git-repo-check']
    if (meta.cwd) args.push('--cd', meta.cwd)
    for (const dir of meta.mountedDirs || []) args.push('--add-dir', dir)
    const id = threadId(meta)
    if (id) args.push('resume', id)
    args.push('--', text)
    return args
  },

  normalize(raw: unknown): ChatEvent[] {
    if (!raw || typeof raw !== 'object') return []
    const r = raw as Record<string, unknown>
    if (r.type === 'thread.started') return [{ kind: 'meta', sessionId: str(r.thread_id) }]
    if (r.type === 'item.completed' || r.type === 'item.started') {
      const item = r.item as Record<string, unknown> | undefined
      if (!item) return []
      const completed = r.type === 'item.completed'
      if (item.type === 'command_execution') {
        return completed
          ? [{ kind: 'tool_result', toolUseId: str(item.id), content: str(item.aggregated_output), isError: item.exit_code !== 0 }]
          : [{ kind: 'tool_use', id: str(item.id), name: 'shell', input: item.command }]
      }
      if (completed && item.type === 'agent_message') return [{ kind: 'text', delta: str(item.text) }]
      if (completed && item.type === 'reasoning') return [{ kind: 'thinking', delta: str(item.text) }]
      return []
    }
    if (r.type === 'turn.completed') {
      const usage = r.usage as Record<string, unknown> | undefined
      return [{ kind: 'usage', inputTokens: Number(usage?.input_tokens) || 0, outputTokens: Number(usage?.output_tokens) || 0 }]
    }
    // Older app-server notifications.
    const method = typeof r.method === 'string' ? r.method : ''
    const params = (r.params && typeof r.params === 'object' ? (r.params as Record<string, unknown>) : {}) as Record<string, unknown>

    // Assistant text delta
    if (method === 'item/agentMessage/delta') {
      const delta = typeof params.delta === 'string' ? params.delta : ''
      return delta ? [{ kind: 'text', delta }] : []
    }
    // Full agent message (non-streaming fallback)
    if (method === 'item/agentMessage/completed') {
      const message = typeof params.message === 'string' ? params.message : ''
      return message ? [{ kind: 'text', delta: message }] : []
    }
    // Reasoning / thinking delta
    if (method === 'item/reasoning/delta' || method === 'item/thinking/delta') {
      const delta = typeof params.delta === 'string' ? params.delta : ''
      return delta ? [{ kind: 'thinking', delta }] : []
    }
    // Tool call started
    if (method === 'item/toolCall/started' || method === 'item/commandExecution/started') {
      return [{
        kind: 'tool_use',
        id: str(params.id || params.callId),
        name: str(params.name || params.tool || 'tool'),
        input: params.input ?? params.arguments ?? params,
      }]
    }
    // Tool call completed
    if (method === 'item/toolCall/completed' || method === 'item/commandExecution/completed') {
      const output = typeof params.output === 'string' ? params.output
        : typeof params.result === 'string' ? params.result
        : ''
      return [{
        kind: 'tool_result',
        toolUseId: str(params.id || params.callId),
        content: output,
        isError: params.isError === true || params.error != null,
      }]
    }
    // Thread id — persist in meta so subsequent turns can resume
    if (method === 'turn/start') {
      const threadId = str(params.threadId)
      return threadId ? [{ kind: 'meta', sessionId: threadId, raw }] : [{ kind: 'meta', raw }]
    }
    // Usage on completion
    if (method === 'turn/completed') {
      const turn = (params.turn && typeof params.turn === 'object') ? params.turn as Record<string, unknown> : {}
      const usage = (turn.usage && typeof turn.usage === 'object') ? turn.usage as Record<string, unknown> : {}
      const out: ChatEvent[] = []
      if (typeof usage.input_tokens === 'number' || typeof usage.output_tokens === 'number') {
        out.push({
          kind: 'usage',
          inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : 0,
          outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : 0,
        })
      }
      out.push({ kind: 'meta', raw })
      return out
    }

    // Fallback — preserve raw for debugging without crashing the UI
    return [{ kind: 'meta', raw }]
  },
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : ''
}
