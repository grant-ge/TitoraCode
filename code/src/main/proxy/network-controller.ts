import { systemEnvironment, type NetworkEnvironment, type NetworkProfile, type NetworkStage } from '../../shared/network'

interface ConnectedRoute {
  region: string
  endpoint: string
  exitIp: string
}

interface NetworkOperations {
  connect(profile: NetworkProfile, signal: AbortSignal, progress: (stage: NetworkStage) => void): Promise<ConnectedRoute>
  stop(): Promise<void>
  changed(state: NetworkEnvironment): void
}

/** A PTY takes its environment and version synchronously from this process.
 * A successful same-route recovery keeps the version of existing terminals.
 */
export class NetworkController {
  state = { ...systemEnvironment }
  private route: ConnectedRoute | null = null
  private attempt: AbortController | null = null
  private active: Promise<void> | null = null
  private stopping: Promise<void> | null = null

  constructor(private ops: NetworkOperations) {}

  private publish(update: Partial<NetworkEnvironment>): void {
    this.state = { ...this.state, ...update }
    this.ops.changed(this.state)
  }

  connect(profile: NetworkProfile, keepDuringPreparation = false, commit?: () => void): Promise<void> {
    if (this.stopping) return Promise.reject(new Error('Network is stopping'))
    if (this.active) return this.active
    const before = this.state
    const attempt = new AbortController()
    this.attempt = attempt
    let preparing = true
    this.publish({ phase: 'connecting', stage: 'preparing', error: '' })
    const progress = (stage: NetworkStage) => {
      attempt.signal.throwIfAborted()
      if (stage === 'switching') preparing = false
      this.publish({ stage })
    }
    this.active = this.ops.connect(profile, attempt.signal, progress).then(route => {
      attempt.signal.throwIfAborted()
      const previous = this.route
      const changed = !previous || previous.region !== route.region ||
        previous.endpoint !== route.endpoint || previous.exitIp !== route.exitIp
      preparing = false
      commit?.()
      this.route = route
      this.publish({ phase: 'on', stage: undefined, enabled: true, expectedIp: profile.exitIp, region: route.region, version: this.state.version + Number(changed) })
    }).catch(async err => {
      if (this.stopping) return
      const cancelled = attempt.signal.aborted
      if (preparing && (cancelled || (keepDuringPreparation && before.phase === 'on'))) {
        this.publish({ ...before, stage: undefined })
        if (!cancelled) throw err
        return
      }
      try {
        await this.ops.stop()
      } catch (cleanupError) {
        const message = [(err as Error).message, (cleanupError as Error).message].join(' · ')
        this.publish({ phase: 'error', stage: undefined, error: message })
        throw new Error(message)
      }
      if (!this.stopping) {
        const version = this.state.version + Number(this.route !== null)
        this.route = null
        this.publish({ phase: cancelled ? 'off' : 'error', stage: undefined, enabled: false,
          expectedIp: '', region: 'auto', version, error: cancelled ? '' : (err as Error).message })
      }
      if (!cancelled) throw err
    }).finally(() => { this.active = null; this.attempt = null })
    return this.active
  }

  cancel(): Promise<void> {
    if (!this.active || this.stopping || this.state.phase !== 'connecting') return Promise.resolve()
    this.publish({ stage: 'cancelling' })
    this.attempt?.abort()
    return this.active
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.attempt?.abort()
    this.publish({ phase: 'stopping', stage: undefined, error: '' })
    this.stopping = Promise.resolve(this.active).catch(() => {}).then(() => this.ops.stop()).then(() => {
      const version = this.state.version + Number(this.route !== null)
      this.route = null
      this.publish({ phase: 'off', enabled: false, expectedIp: '', region: 'auto', version })
    }).catch(err => {
      this.publish({ phase: 'error', stage: undefined, error: (err as Error).message })
      throw err
    }).finally(() => { this.stopping = null })
    return this.stopping
  }
}
