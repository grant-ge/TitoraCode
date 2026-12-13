import { execFile, spawn, type ChildProcess } from 'child_process'
import { randomUUID } from 'crypto'
import log from '../logger'
import { buildCleanEnv } from '../utils/clean-env'
import { StreamJsonParser } from './stream-parser'
import { getEngineHandler, type Engine } from './engines'
import type { ChatStore } from './chat-store'
import type { ChatEndPayload, ChatStreamPayload } from './chat-types'
import { CANCEL_GRACE_MS, MAX_CONCURRENT, TURN_TIMEOUT_MS } from './constants'

export interface ChatManagerDeps {
  store: ChatStore
  /** Returns absolute path to the CLI binary for the requested engine.
   *  Returns empty string if not installed. */
  getCliBinaryPath: (engine: Engine) => string
  /**
   * Optional args to prepend before the normal buildArgs output. Used by
   * tests to invoke `node fake-claude.mjs <args>` where the binary is 'node'
   * and the prefix is the fixture path. Production code leaves this empty.
   */
  argsPrefix?: string[]
  regionEnv: () => Record<string, string>
  extraEnv: () => Record<string, string>
  onEvent: (p: ChatStreamPayload) => void
  onEnd: (p: ChatEndPayload) => void
}

interface Inflight {
  child: ChildProcess
  requestId: string
  watchdog: NodeJS.Timeout
  killTimer: NodeJS.Timeout | null
  cancelled: boolean
  timedOut: boolean
  closed: Promise<void>
  reaped?: boolean
}

export class ChatManager {
  private inflight = new Map<string, Inflight>()

  /** Test-only override — set by integration tests via `(mgr as any).__testOverrideTimeoutMs`. */
  private __testOverrideTimeoutMs?: number

  constructor(private readonly deps: ChatManagerDeps) {}

  inflightCount(): number {
    return this.inflight.size
  }

  async send(chatId: string, text: string): Promise<{ requestId: string }> {
    if (this.inflight.has(chatId)) {
      throw new Error('busy')
    }
    if (this.inflight.size >= MAX_CONCURRENT) {
      throw new Error('too_many_concurrent_chats')
    }

    const meta = this.deps.store.get(chatId)
    if (!meta) throw new Error('invalid_chat_id')

    const engine: Engine = meta.engine ?? 'claude'
    const handler = getEngineHandler(engine)

    const binary = this.deps.getCliBinaryPath(engine)
    if (!binary) throw new Error('cli_missing')

    const baseArgs = handler.buildArgs({ meta, text })
    const args = [...(this.deps.argsPrefix ?? []), ...baseArgs]
    const env = buildCleanEnv(this.deps.regionEnv(), this.deps.extraEnv())

    handler.preflight?.(env)

    let child: ChildProcess
    try {
      child = spawn(binary, args, {
        cwd: meta.cwd,
        detached: process.platform !== 'win32',
        env,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch (err) {
      log.warn('[chat] spawn failed:', err)
      throw new Error('spawn_failed')
    }

    const requestId = randomUUID()
    const parser = new StreamJsonParser()
    let sessionFromInit: string | null = null

    const emitParsed = (objects: unknown[]) => {
      for (const raw of objects) {
        const events = handler.normalize(raw)
        for (const event of events) {
          if (event.kind === 'meta' && event.sessionId) {
            sessionFromInit = event.sessionId
          }
          this.deps.onEvent({ requestId, event })
        }
      }
    }

    let oversized = false
    function consume(parse: () => unknown[]) {
      if (oversized) return
      let objects
      try {
        objects = parse()
      } catch (error) {
        if (!(error instanceof RangeError)) throw error
        oversized = true
        stopOversized()
        return
      }
      emitParsed(objects)
    }
    const stopOversized = () => this.killChild(rec)
    child.stdout!.on('data', (chunk: Buffer) => consume(() => parser.feed(chunk)))

    // Flush any incomplete UTF-8 bytes buffered in the StringDecoder
    child.stdout!.on('end', () => {
      consume(() => parser.end())
    })

    child.stderr!.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8').trimEnd()
      if (text) log.warn('[chat] stderr:', text)
    })

    let finish!: () => void
    const rec: Inflight = {
      closed: new Promise<void>(resolve => { finish = resolve }),
      child,
      requestId,
      watchdog: undefined as unknown as NodeJS.Timeout,
      killTimer: null,
      cancelled: false,
      timedOut: false,
    }
    this.inflight.set(chatId, rec)

    const timeoutMs = this.__testOverrideTimeoutMs ?? TURN_TIMEOUT_MS
    rec.watchdog = setTimeout(() => {
      log.warn('[chat] turn timeout', { chatId })
      const cur = this.inflight.get(chatId)
      if (!cur) return
      cur.timedOut = true
      this.killChild(cur)
    }, timeoutMs)

    child.on('error', (err) => {
      log.warn('[chat] child error:', err)
    })

    child.once('close', async (code, signal) => {
      clearTimeout(rec.watchdog)
      if (rec.killTimer) clearTimeout(rec.killTimer)
      // Never send a delayed signal after the child/group has been reaped.
      rec.reaped = true
      // Descendants may close the pipes before exiting.
      if (this.hasGroup(rec)) {
        this.signal(rec, 'SIGKILL')
        while (this.hasGroup(rec)) await new Promise(resolve => setTimeout(resolve, 100))
      }

      const finalSession = sessionFromInit ?? handler.session(meta)

      let ok = code === 0
      let error: string | undefined
      if (oversized) {
        ok = false
        error = 'output_too_large'
      } else if (rec.timedOut) {
        ok = false
        error = 'timeout'
      } else if (rec.cancelled) {
        ok = false
        error = 'cancelled'
      } else if (!ok) {
        error = `exit_${code ?? signal ?? 'unknown'}`
      }

      if (ok) {
        // Successful turn — bump counter and persist session id
        await this.deps.store
          .update(chatId, {
            messageCount: meta.messageCount + 1,
            [handler.sessionField]: finalSession,
          })
          .catch((err) => log.warn('[chat] store.update failed:', err))
      } else if (finalSession && !handler.session(meta)) {
        // First-turn failure — still persist the session id so retry can resume
        await this.deps.store
          .update(chatId, { [handler.sessionField]: finalSession })
          .catch((err) => log.warn('[chat] failed to persist sessionId on first-turn failure:', err))
      }

      this.inflight.delete(chatId)
      finish()
      this.deps.onEnd({
        requestId,
        ok,
        error,
        [handler.sessionField]: finalSession ?? undefined,
      })
    })

    return { requestId }
  }

  cancel(chatId: string): void {
    const rec = this.inflight.get(chatId)
    if (!rec) return
    rec.cancelled = true
    this.killChild(rec)
  }

  /**
   * Cancel + wait for the child to exit (up to CANCEL_GRACE_MS + 500ms slack).
   * Callers that immediately delete or reuse the chat's cwd must use this
   * rather than fire-and-forget `cancel()` — otherwise the child can keep
   * writing to a soon-to-be-deleted directory during the SIGTERM→SIGKILL
   * grace window (spec §6.5).
   */
  async cancelAndWait(chatId: string): Promise<void> {
    const rec = this.inflight.get(chatId)
    if (!rec) return
    this.cancel(chatId)
    let timer: NodeJS.Timeout | undefined
    try {
      await Promise.race([rec.closed, new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('chat_exit_unconfirmed')), CANCEL_GRACE_MS + 500)
      })])
    } finally {
      clearTimeout(timer)
    }
  }

  async cancelAll(): Promise<void> {
    await Promise.allSettled(Array.from(this.inflight.keys(), id => this.cancelAndWait(id)))
    if (this.inflight.size) log.error('Unconfirmed chat exits', [...this.inflight.keys()])
  }

  private hasGroup({ child }: Inflight): boolean {
    if (!child.pid || process.platform === 'win32') return false
    try { return process.kill(-child.pid, 0) } catch { return false }
  }

  private signal({ child }: Inflight, signal: NodeJS.Signals) {
    if (!child.pid) return
    if (process.platform === 'win32') {
      if (child.exitCode === null && child.signalCode === null) {
        execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 2000 },
          err => { if (err) log.warn('Chat tree stop failed', err) })
      }
      return
    }
    try { process.kill(-child.pid, signal) } catch { /* group already exited */ }
  }

  private killChild(rec: Inflight): void {
    if (rec.killTimer || rec.reaped) return
    this.signal(rec, 'SIGTERM')
    rec.killTimer = setTimeout(() => this.signal(rec, 'SIGKILL'), CANCEL_GRACE_MS)
  }
}
