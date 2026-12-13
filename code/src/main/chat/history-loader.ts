import { open } from 'fs/promises'
import { join } from 'path'
import type { ChatEvent, ChatMeta } from './chat-types'
import { normalize } from './normalizer'

/**
 * Claude Code encodes a project's cwd as the JSONL directory name by
 * normalizing path separators to '/' and then replacing every '/' with '-'.
 * Observed at `~/.claude/projects/` and `{CLAUDE_CONFIG_DIR}/projects/`.
 *   /Users/alice/proj        →  -Users-alice-proj
 *   C:\Users\alice\proj      →  C:-Users-alice-proj  (Windows)
 *
 * On Windows, meta.cwd contains backslashes; without the normalize-first
 * step, the JSONL path would never match what Claude Code wrote and
 * history reload would silently return [] on every chat.
 */
export function encodeCwd(cwd: string): string {
  return cwd.replace(/\\/g, '/').replace(/\//g, '-')
}

/** Read complete JSONL records backwards by byte offset while keeping each page chronological. */
export async function loadHistoryPage(meta: ChatMeta, claudeConfigDir: string, before?: number) {
  const empty = { events: [] as ChatEvent[], before: null as number | null, skipped: false }
  if (meta.engine === 'codex' || !meta.claudeSessionId || !/^[a-zA-Z0-9_-]+$/.test(meta.claudeSessionId)) return empty
  const path = join(claudeConfigDir, 'projects', encodeCwd(meta.cwd), meta.claudeSessionId + '.jsonl')
  return readHistoryPage(path, normalize, before)
}

export async function readHistoryPage(path: string, parse: (raw: unknown) => ChatEvent[], before?: number) {
  const empty = { events: [] as ChatEvent[], before: null as number | null, skipped: false }
  let file
  try {
    file = await open(path, 'r')
    const info = await file.stat()
    if (!info.isFile()) return empty
    const end = Math.min(Number.isSafeInteger(before) ? Math.max(0, before!) : info.size, info.size)
    if (!end) return empty
    // Grow a page only if a single JSON record spans the normal page boundary.
    let span = 256 * 1024
    while (true) {
      const start = Math.max(0, end - span)
      const bytes = Buffer.alloc(end - start)
      let filled = 0
      while (filled < bytes.length) {
        const read = await file.read(bytes, filled, bytes.length - filled, start + filled)
        if (!read.bytesRead) break
        filled += read.bytesRead
      }
      const buffer = bytes.subarray(0, filled)
      const first = start ? buffer.indexOf(10) + 1 : 0
      if (start && (!first || first === filled)) {
        if (span < 4 * 1024 * 1024) { span *= 2; continue }
        return { events: [], before: start, skipped: true }
      }
      const events: ChatEvent[] = []
      for (const line of buffer.toString('utf8', first).split('\n')) {
        if (!line) continue
        try {
          for (const event of parse(JSON.parse(line))) events.push(event)
        } catch { /* An interrupted write can leave an incomplete last line. */ }
      }
      return { events, before: start ? start + first : null, skipped: false }
    }
  } catch {
    return empty
  } finally {
    await file?.close()
  }
}

export async function loadHistory(meta: ChatMeta, claudeConfigDir: string): Promise<ChatEvent[]> {
  return (await loadHistoryPage(meta, claudeConfigDir)).events
}
