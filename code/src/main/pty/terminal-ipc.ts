import { ipcMain } from 'electron'
import type { TerminalOptions, TerminalResult, TerminalSession } from '../../shared/terminal'
import type { SessionRecorder } from '../session/session-recorder'
import type { StatsCollector } from '../stats/stats-collector'
import type { Analytics } from '../analytics'
import type { PtyOutputMonitor } from './pty-output-monitor'
import { PtyManager } from './pty-manager'
import { OutputChannel } from './output-channel'
import log from '../logger'

type Metadata = Omit<TerminalSession, 'id' | 'exited' | 'cwd'>

interface TerminalDeps {
  ptyMonitor: PtyOutputMonitor
  statsCollector: StatsCollector
  sessionRecorder: SessionRecorder
  analytics: Analytics
  safeSend(channel: string, ...args: unknown[]): void
  updateSleepBlocker(): void
  isValidDirectory(path: string): Promise<boolean>
  closing(): boolean
  beforeLaunch(): Promise<unknown>
  prepare(options: TerminalOptions): { env: Record<string, string>; command?: string; metadata: Metadata }
}

export function registerTerminalIPC(deps: TerminalDeps) {
  const { ptyMonitor, sessionRecorder, statsCollector, analytics, safeSend, updateSleepBlocker, isValidDirectory } = deps
  const ptyManager = new PtyManager()
  const terminalSessions = new Map<string, Metadata & { channel: OutputChannel; cwd: string; exited: boolean; exitCode?: number }>()
  const removers: Array<() => void> = []
  function listen(channel: string, listener: Parameters<typeof ipcMain.on>[1]) {
    ipcMain.on(channel, listener)
    removers.push(() => ipcMain.removeListener(channel, listener))
  }

  ipcMain.handle('pty:cwd', async (_event, id: string) => {
    const cwd = await ptyManager.currentDirectory(id)
    return cwd && await isValidDirectory(cwd) ? cwd : null
  })

  // IPC: PTY — supports launching claude directly
  ipcMain.handle('pty:create', async (_event, options: TerminalOptions): Promise<TerminalResult> => {
    let spawned: string | undefined
    try {
      log.info(`[pty:create] cwd=${options.cwd} launchClaude=${options.launchClaude}`)
      // Validate cwd exists and is a directory
      if (!await isValidDirectory(options.cwd)) {
        log.error(`[pty:create] invalid cwd: ${options.cwd}`)
        return { error: `Directory does not exist: ${options.cwd}` }
      }

      await deps.beforeLaunch()
      if (deps.closing() || _event.sender.isDestroyed()) return { error: 'Workspace closed' }
      const { env, command, metadata } = deps.prepare(options)
      const id = spawned = ptyManager.create(options.cwd, env, command, [])
      const channel = new OutputChannel(
        (token, data) => safeSend('pty:data:' + id, { token, data }),
        () => ptyManager.setPaused(id, true),
        () => ptyManager.setPaused(id, false),
      )
      const terminal = { exitCode: undefined as number | undefined, channel, cwd: options.cwd, ...metadata, exited: false }
      terminalSessions.set(id, terminal)
      ptyManager.onData(id, (data) => {
        channel.push(data)
        ptyMonitor.feed(id, data)
        sessionRecorder.recordData(id, data)
      })
      ptyManager.onExit(id, (exitCode) => {
        terminal.exited = true
        terminal.exitCode = exitCode
        channel.flush()
        safeSend('pty:exit', { id, exitCode })
        ptyMonitor.unwatch(id)
        updateSleepBlocker()
        statsCollector.sessionClose(id)
        sessionRecorder.closeSession(id)
      })
      ptyMonitor.watch(id)
      const title = options.cwd.replace(/\\/g, '/').split('/').pop() || 'terminal'
      sessionRecorder.startSession(id, options.cwd, title)
      statsCollector.sessionStart(id, options.cwd)
      statsCollector.logEvent('tab:create', options.cwd)
      analytics.track('tab_create')
      return { id, ...metadata }
    } catch (err) {
      if (spawned) {
        terminalSessions.delete(spawned)
        await ptyManager.kill(spawned)
      }
      log.error('pty:create failed:', err)
      return { error: (err as Error).message }
    }
  })

  ipcMain.handle('pty:sessions', (): TerminalSession[] => Array.from(terminalSessions, ([id, { cwd, environmentVersion, region, timeZone, environmentKey, exited }]) => ({
    id, cwd, environmentVersion, region, timeZone, environmentKey, exited,
  })))
  listen('pty:attach', (_event, id, token) => {
    const terminal = terminalSessions.get(id)
    if (!terminal || typeof token !== 'string' || !token || token.length > 128) return
    terminal.channel.attach(token)
    if (terminal.exited) safeSend('pty:exit', { id, exitCode: terminal.exitCode })
  })
  listen('pty:detach', (_event, id, token) => terminalSessions.get(id)?.channel.detach(token))
  listen('pty:consumed', (_event, id, token, count) => terminalSessions.get(id)?.channel.acknowledge(token, count))

  listen('pty:write', (_event, payload) => {
    if (!payload || typeof payload.id !== 'string' || typeof payload.data !== 'string') return
    ptyManager.write(payload.id, payload.data)
    // sessionRecorder.recordInput removed: do not record keystrokes for security
  })

  listen('pty:resize', (_event, payload) => {
    if (!payload || typeof payload.id !== 'string') return
    ptyManager.resize(payload.id, payload.cols, payload.rows)
  })

  listen('pty:kill', (_event, payload: unknown) => {
    const { id } = (payload || {}) as { id?: string }
    if (typeof id !== 'string') return
    terminalSessions.get(id)?.channel.keepTail()
    void ptyManager.kill(id)
    terminalSessions.delete(id)
    statsCollector.logEvent('tab:close', id)
    analytics.track('tab_close')
  })

  ipcMain.handle('pty:killAll', () => closeAllTerminals())

  async function closeAllTerminals() {
    for (const { channel } of terminalSessions.values()) channel.keepTail()
    terminalSessions.clear()
    const pending = await ptyManager.killAll()
    if (pending.length) log.error('Pending terminal cleanup', pending)
  }

  return {
    background() { for (const { channel } of terminalSessions.values()) channel.keepTail() },
    counts() { return { processes: ptyManager.size, channels: terminalSessions.size } },
    dispose() {
      for (const remove of removers) remove()
      for (const name of ['pty:cwd', 'pty:create', 'pty:sessions', 'pty:killAll']) ipcMain.removeHandler(name)
      return closeAllTerminals()
    },
  }
}
