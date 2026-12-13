import { app } from 'electron'
import { join } from 'path'
import {
  existsSync, mkdirSync, createReadStream, readFileSync,
} from 'fs'
import { rename, writeFile, appendFile, open, opendir, stat, unlink } from 'fs/promises'
import { createInterface } from 'readline'
import log from '../logger'

const MAX_SESSION_SIZE = 10 * 1024 * 1024 // 10MB per session
const MAX_TOTAL_SIZE = 500 * 1024 * 1024  // 500MB total
const MIN_SESSION_SIZE = 100              // bytes — sessions smaller than this are auto-deleted
const INDEX_FILE = 'index.json'

export interface SessionMeta {
  id: string
  cwd: string
  title: string
  createdAt: number
  closedAt?: number
  size: number
  incomplete?: boolean
}

interface Recording {
  meta: SessionMeta
  size: number
  buffer: string
  pendingBytes: number
  writing?: Promise<void>
  timer?: NodeJS.Timeout
  stopped?: boolean
}

export class SessionRecorder {
  private sessionsDir: string
  private index: SessionMeta[] = []
  get pendingCount() { return this.activeSessions.size + this.closing.size }

  private activeSessions = new Map<string, Recording>()
  private closing = new Map<string, Promise<void>>()
  private searchGeneration = 0
  private startupMaintenance: Promise<void>

  constructor() {
    this.sessionsDir = join(app.getPath('userData'), 'sessions')
    mkdirSync(this.sessionsDir, { recursive: true })
    const validIndex = this.loadIndex()
    this.startupMaintenance = this.reconcileFiles(validIndex).catch(error => log.warn('Unable to check recordings:', error))
  }

  private get indexPath(): string {
    return join(this.sessionsDir, INDEX_FILE)
  }

  private loadIndex(): boolean {
    try {
      if (existsSync(this.indexPath)) {
        const raw = readFileSync(this.indexPath, 'utf-8')
        const records: unknown = JSON.parse(raw)
        if (!Array.isArray(records)) throw new Error('Invalid session index')
        this.index = records.filter((item): item is SessionMeta => !!item && SessionRecorder.isValidId(item.id)
          && typeof item.cwd === 'string' && typeof item.title === 'string' && Number.isFinite(item.createdAt))
        return this.index.length === records.length
      }
    } catch (err) {
      log.warn('SessionRecorder: failed to load index:', err)
      this.index = []
    }
    return false
  }

  private async reconcileFiles(validIndex: boolean) {
    const prior = new Map(this.index.map(meta => [meta.id, meta]))
    let updated = false
    const directory = await opendir(this.sessionsDir)
    for await (const file of directory) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue
      const id = file.name.slice(0, -6)
      if (!SessionRecorder.isValidId(id) || this.activeSessions.has(id)) continue
      const path = this.getSessionPath(id)
      const meta = prior.get(id)
      if (!meta) {
        if (validIndex && !this.index.some(current => current.id === id)) await unlink(path).catch(() => {})
        continue
      }
      if (meta.closedAt) continue
      const info = await stat(path).catch(() => null)
      if (info) {
        meta.size = info.size
        meta.closedAt = info.mtimeMs
        meta.incomplete = true
        updated = true
      }
    }
    if (updated) this.saveIndex()
    await this.enforceStorageLimit()
  }

  private pendingIndex?: Promise<void>
  private dirty = false

  private saveIndex(): void {
    this.dirty = true
    if (this.pendingIndex) return
    this.pendingIndex = Promise.resolve().then(async () => {
      try {
        while (this.dirty) {
          this.dirty = false
          const temp = this.indexPath + '.tmp'
          await writeFile(temp, JSON.stringify(this.index), { mode: 0o600 })
          await rename(temp, this.indexPath)
        }
      } catch (err) {
        log.warn('SessionRecorder: failed to save index:', err)
      } finally {
        this.pendingIndex = undefined
        if (this.dirty) this.saveIndex()
      }
    })
  }

  private static isValidId(id: string): boolean {
    return typeof id === 'string' && /^[a-zA-Z0-9-]{1,64}$/.test(id)
  }

  private getSessionPath(id: string): string {
    return join(this.sessionsDir, `${id}.jsonl`)
  }

  /** Start recording a new session */
  startSession(sessionId: string, cwd: string, title: string): void {
    if (!SessionRecorder.isValidId(sessionId)) return
    const meta: SessionMeta = {
      id: sessionId,
      cwd,
      title,
      createdAt: Date.now(),
      size: 0
    }
    this.activeSessions.set(sessionId, { meta, size: 0, buffer: '', pendingBytes: 0 })
    this.index.push(meta)
    this.saveIndex()
  }

  /** Record PTY output data */
  recordData(sessionId: string, data: string): void {
    const session = this.activeSessions.get(sessionId)
    if (!session || session.stopped || session.meta.incomplete) return
    const line = JSON.stringify({ t: Date.now(), d: data, s: 'pty' }) + '\n'
    const bytes = Buffer.byteLength(line)
    if (session.size + bytes > MAX_SESSION_SIZE || session.pendingBytes + bytes > 512 * 1024) {
      session.meta.incomplete = true
      return
    }
    session.buffer += line
    session.size += bytes
    session.pendingBytes += bytes
    if (!session.timer && !session.writing) {
      session.timer = setTimeout(() => { void this.flush(session) }, 16)
    }
  }

  private async flush(session: Recording): Promise<void> {
    clearTimeout(session.timer)
    session.timer = undefined
    if (session.writing) return session.writing
    const drain = async () => {
      while (session.buffer) {
        const batch = session.buffer
        session.buffer = ''
        try {
          await appendFile(this.getSessionPath(session.meta.id), batch, { mode: 0o600 })
          session.pendingBytes -= Buffer.byteLength(batch)
        } catch (error) {
          log.warn('Terminal recording stopped:', error)
          session.meta.incomplete = true
          session.buffer = ''
          break
        }
      }
    }
    session.writing = drain().finally(() => { session.writing = undefined })
    return session.writing
  }

  /** Record user input — disabled: do not record keystrokes for security */
  recordInput(_sessionId: string, _data: string): void { /* no-op */ }

  /** Close a session */
  closeSession(sessionId: string): Promise<void> {
    const previous = this.closing.get(sessionId)
    if (previous) return previous
    const task = this.finishSession(sessionId).finally(() => this.closing.delete(sessionId))
    this.closing.set(sessionId, task)
    return task
  }

  async drain(): Promise<void> {
    await Promise.all([this.startupMaintenance, ...this.closing.values()])
    while (this.pendingIndex) await this.pendingIndex
  }

  private async finishSession(sessionId: string): Promise<void> {
    const session = this.activeSessions.get(sessionId)
    if (!session) return
    session.stopped = true
    await this.flush(session)
    this.activeSessions.delete(sessionId)
    if (!this.index.includes(session.meta)) return

    // Get actual file size
    const path = this.getSessionPath(sessionId)
    let actualSize = 0
    try { actualSize = (await stat(path)).size } catch { /* file may not exist */ }

    // Delete empty/tiny sessions
    if (actualSize < MIN_SESSION_SIZE && !session.meta.incomplete) {
      try { await unlink(path) } catch { /* ignore */ }
      this.index = this.index.filter(m => m.id !== sessionId)
      log.info(`SessionRecorder: deleted empty session ${sessionId} (${actualSize} bytes)`)
      this.saveIndex()
      return
    }

    const meta = this.index.find(m => m.id === sessionId)
    if (meta) {
      meta.closedAt = Date.now()
      meta.size = actualSize
    }
    this.saveIndex()

    // Check total storage and clean up if needed
    await this.enforceStorageLimit()
  }

  /** Get list of all sessions (newest first) */
  listSessions(): SessionMeta[] {
    return [...this.index].sort((a, b) => b.createdAt - a.createdAt)
  }

  async readPage(id: string, offset: number, end?: number) {
    if (!SessionRecorder.isValidId(id) || !Number.isSafeInteger(offset) || offset < 0) return null
    const session = this.activeSessions.get(id)
    if (offset === 0 && session) await this.flush(session)
    let file
    try {
      file = await open(this.getSessionPath(id), 'r')
      const info = await file.stat()
      if (!info.isFile()) return null
      const boundary = Math.min(info.size, Number.isSafeInteger(end) ? Math.max(0, end!) : info.size)
      const bytes = Buffer.alloc(Math.max(0, Math.min(65536, boundary - offset)))
      const { bytesRead } = await file.read(bytes, 0, bytes.length, offset)
      return { bytes: bytes.subarray(0, bytesRead), end: bytesRead ? boundary : offset }
    } catch {
      return null
    } finally {
      await file?.close()
    }
  }

  /** Delete a single session */
  async deleteSession(sessionId: string): Promise<void> {
    if (SessionRecorder.isValidId(sessionId)) await this.removeRecordings(new Set([sessionId]))
  }

  private async removeRecordings(ids: Set<string>) {
    const removed = this.index.filter(meta => ids.has(meta.id))
    this.index = this.index.filter(meta => !ids.has(meta.id))
    this.saveIndex()
    // Stop every selected recording before awaiting I/O, retaining sessions
    // opened after Clear History was clicked.
    const writes = new Map<string, Promise<void> | undefined>()
    for (const { id } of removed) {
      const recording = this.activeSessions.get(id)
      if (recording) {
        recording.stopped = true
        clearTimeout(recording.timer)
        recording.buffer = ''
        writes.set(id, recording.writing)
        this.activeSessions.delete(id)
      }
    }
    const failures: SessionMeta[] = []
    for (const meta of removed) {
      const id = meta.id
      await writes.get(id)
      await this.closing.get(id)
      await unlink(this.getSessionPath(id)).catch(error => {
        if (error.code !== 'ENOENT') {
          log.warn('Unable to delete recording', id, error)
          failures.push(meta)
        }
      })
    }
    if (failures.length) {
      this.index.push(...failures)
      this.saveIndex()
      throw new Error('Unable to remove all selected recordings')
    }
  }

  /** Search sessions for a keyword (returns matching session IDs with context) */
  async searchSessions(query: string): Promise<{ id: string; matches: string[] }[]> {
    const results: { id: string; matches: string[] }[] = []
    const generation = ++this.searchGeneration
    if (typeof query !== 'string' || !query.trim()) return results
    const lowerQuery = query.toLowerCase()
    const MAX_SEARCH_SESSIONS = 50
    const TIMEOUT_MS = 3000
    const YIELD_INTERVAL = 5

    const startTime = Date.now()
    let searched = 0

    for (const meta of this.index) {
      if (generation !== this.searchGeneration || searched >= MAX_SEARCH_SESSIONS) break
      if (Date.now() - startTime > TIMEOUT_MS) break

      const path = this.getSessionPath(meta.id)
      if (!existsSync(path)) continue

      searched++

      // Yield to event loop every YIELD_INTERVAL files
      if (searched % YIELD_INTERVAL === 0) {
        await new Promise<void>(r => setImmediate(r))
      }

      try {
        const input = createReadStream(path, { encoding: 'utf8', end: MAX_SESSION_SIZE + 65536 })
        const lines = createInterface({ input, crlfDelay: Infinity })
        try {
          const matches: string[] = []
          for await (const line of lines) {
            if (generation !== this.searchGeneration || Date.now() - startTime > TIMEOUT_MS) break
            if (!line) continue
            try {
              const entry = JSON.parse(line) as { t: number; d: string; s: string }
              // Strip ANSI for search
              const clean = entry.d.replace(/\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\].*?(?:\x07|\x1B\\))/g, '')
              if (clean.toLowerCase().includes(lowerQuery)) {
                // Extract ~80 chars context around match
                const idx = clean.toLowerCase().indexOf(lowerQuery)
                const start = Math.max(0, idx - 30)
                const end = Math.min(clean.length, idx + query.length + 50)
                matches.push(clean.slice(start, end).trim())
                if (matches.length >= 3) break // max 3 matches per session
              }
            } catch { /* skip malformed lines */ }
          }

          if (matches.length > 0) {
            results.push({ id: meta.id, matches })
          }
        } finally {
          lines.close()
          input.destroy()
        }
      } catch { /* ignore read errors */ }
    }

    return results
  }

  /** Clear all session history */
  async clearAll(): Promise<void> {
    await this.removeRecordings(new Set(this.index.map(meta => meta.id)))
  }

  /** Enforce total storage limit by removing oldest sessions */
  private async enforceStorageLimit(): Promise<void> {
    const totalSize = this.index.reduce((sum, meta) => sum + (this.activeSessions.get(meta.id)?.size ?? meta.size), 0)
    if (totalSize <= MAX_TOTAL_SIZE) return

    // Sort by createdAt ascending (oldest first)
    const sorted = [...this.index].sort((a, b) => a.createdAt - b.createdAt)
    let removed = 0
    for (const meta of sorted) {
      if (totalSize - removed <= MAX_TOTAL_SIZE) break
      if (this.activeSessions.has(meta.id)) continue
      const path = this.getSessionPath(meta.id)
      try {
        const size = meta.size
        await unlink(path)
        removed += size
        this.index = this.index.filter(m => m.id !== meta.id)
      } catch { /* ignore */ }
    }
    this.saveIndex()
    log.info(`SessionRecorder: cleaned up ${(removed / 1024 / 1024).toFixed(1)}MB of old sessions`)
  }
}
