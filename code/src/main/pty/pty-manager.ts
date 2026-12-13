import * as pty from 'node-pty'
import { randomUUID } from 'crypto'
import { execFile } from 'child_process'
import { readlink } from 'fs/promises'
import { promisify } from 'util'
import * as os from 'os'
import log from '../logger'

// Re-export for backward compat with existing import sites.
// New code should import directly from '../utils/clean-env'.
export { buildCleanEnv, DEFAULT_REGION_ENV } from '../utils/clean-env'

interface PtySession {
  process: pty.IPty
  closing?: Promise<boolean>
  finish?: (ok: boolean) => void
  onDataCallbacks: ((data: string) => void)[]
  onExitCallbacks: ((exitCode: number) => void)[]
}

export class PtyManager {
  private sessions = new Map<string, PtySession>()

  /**
   * Create a new PTY session.
   * @param cwd — working directory
   * @param env — the COMPLETE env to use (built by caller via buildCleanEnv)
   * @param command — shell binary (default: user's SHELL)
   * @param args — shell args
   */
  create(cwd: string, env?: Record<string, string>, command?: string, args?: string[]): string {
    const id = randomUUID()
    const isWin = os.platform() === 'win32'
    const shell = command || (isWin ? 'powershell.exe' : process.env.SHELL || '/bin/zsh')

    try {
      const ptyProcess = pty.spawn(shell, args || [], {
        name: 'xterm-256color',
        cols: 120,
        rows: 30,
        cwd,
        env: (env || {}) as Record<string, string>,
      })

      // On Windows, switch console codepage to UTF-8 (65001) to prevent GBK mojibake
      if (isWin && !command) {
        ptyProcess.write('chcp 65001 >nul 2>&1\r')
      }

      const session: PtySession = {
        process: ptyProcess,
        onDataCallbacks: [],
        onExitCallbacks: []
      }

      ptyProcess.onData((data) => {
        session.onDataCallbacks.forEach((cb) => cb(data))
      })

      ptyProcess.onExit(({ exitCode }) => {
        this.sessions.delete(id)
        session.finish?.(true)
        for (const cb of session.onExitCallbacks) {
          try { cb(exitCode) } catch (err) { log.error('PTY cleanup failed', err) }
        }
        session.onDataCallbacks = []
        session.onExitCallbacks = []
      })

      this.sessions.set(id, session)
      return id
    } catch (err) {
      log.error(`PTY spawn failed for shell="${shell}" cwd="${cwd}":`, err)
      throw new Error(`Failed to create terminal: ${(err as Error).message}`)
    }
  }

  async currentDirectory(id: string): Promise<string | null> {
    const pid = this.sessions.get(id)?.process.pid
    if (!pid) return null
    try {
      if (process.platform === 'linux') return await readlink(`/proc/${pid}/cwd`)
      if (process.platform === 'darwin') {
        const { stdout } = await promisify(execFile)('/usr/sbin/lsof', [
          '-a', '-p', String(pid), '-d', 'cwd', '-Fn',
        ], { timeout: 1500 })
        return stdout.split('\n').find(line => line.startsWith('n/'))?.slice(1) || null
      }
    } catch { /* The shell may have exited since the tab was selected. */ }
    return null
  }

  setPaused(id: string, paused: boolean): void {
    const proc = this.sessions.get(id)?.process
    if (paused) proc?.pause()
    else proc?.resume()
  }

  write(id: string, data: string): void {
    const session = this.sessions.get(id)
    if (!session) {
      log.warn(`PTY write to dead session: ${id}`)
      return
    }
    session.process.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    if (cols < 1 || rows < 1 || !Number.isFinite(cols) || !Number.isFinite(rows)) return
    try {
      this.sessions.get(id)?.process.resize(Math.floor(cols), Math.floor(rows))
    } catch { /* PTY already exited — ignore resize */ }
  }

  get size(): number { return this.sessions.size }

  kill(id: string): Promise<boolean> {
    const session = this.sessions.get(id)
    if (!session) return Promise.resolve(true)
    if (session.closing) return session.closing
    session.closing = new Promise(resolve => {
      const signal = (name: string) => {
        if (this.sessions.get(id) !== session) return
        try { session.process.kill(name) } catch { /* wait for onExit */ }
      }
      const term = setTimeout(() => signal('SIGTERM'), 300)
      const force = setTimeout(() => signal('SIGKILL'), 1200)
      const deadline = setTimeout(() => {
        log.error('PTY exit not confirmed', id)
        session.closing = undefined
        session.finish?.(false)
      }, 2300)
      session.finish = ok => {
        clearTimeout(term)
        clearTimeout(force)
        clearTimeout(deadline)
        session.finish = undefined
        resolve(ok)
      }
      try { session.process.resume() } catch { /* already exited */ }
      signal('SIGHUP')
    })
    return session.closing
  }

  async killAll(): Promise<string[]> {
    const ids = [...this.sessions.keys()]
    const results = await Promise.all(ids.map(id => this.kill(id)))
    return ids.filter((_, i) => !results[i])
  }

  onData(id: string, callback: (data: string) => void): void {
    this.sessions.get(id)?.onDataCallbacks.push(callback)
  }

  onExit(id: string, callback: (exitCode: number) => void): void {
    this.sessions.get(id)?.onExitCallbacks.push(callback)
  }
}
