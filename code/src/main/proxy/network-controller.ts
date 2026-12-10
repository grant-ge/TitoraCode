import { systemEnvironment, type NetworkEnvironment, type NetworkProfile } from '../../shared/network'

interface ConnectedRoute {
  region: string
  endpoint: string
  exitIp: string
}

interface NetworkOperations {
  connect(profile: NetworkProfile, signal: AbortSignal): Promise<ConnectedRoute>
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

  connect(profile: NetworkProfile): Promise<void> {
    if (this.stopping) return Promise.reject(new Error('Network is stopping'))
    if (this.active) return this.active
    this.publish({ phase: 'connecting', error: '' })
    this.attempt = new AbortController()
    this.active = this.ops.connect(profile, this.attempt.signal).then(route => {
      if (this.stopping) return
      const previous = this.route
      const changed = !previous || previous.region !== route.region ||
        previous.endpoint !== route.endpoint || previous.exitIp !== route.exitIp
      this.route = route
      this.publish({ phase: 'on', enabled: true, expectedIp: profile.exitIp, region: route.region, version: this.state.version + Number(changed) })
    }).catch(async err => {
      if (this.stopping) return
      try {
        await this.ops.stop()
      } catch (cleanupError) {
        const message = [(err as Error).message, (cleanupError as Error).message].join(' · ')
        this.publish({ phase: 'error', error: message })
        throw new Error(message)
      }
      if (!this.stopping) {
        const version = this.state.version + Number(this.route !== null)
        this.route = null
        this.publish({ phase: 'error', enabled: false, expectedIp: '', region: 'auto', version, error: (err as Error).message })
      }
      throw err
    }).finally(() => { this.active = null; this.attempt = null })
    return this.active
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping
    this.attempt?.abort()
    this.publish({ phase: 'stopping', error: '' })
    this.stopping = Promise.resolve(this.active).catch(() => {}).then(() => this.ops.stop()).then(() => {
      const version = this.state.version + Number(this.route !== null)
      this.route = null
      this.publish({ phase: 'off', enabled: false, expectedIp: '', region: 'auto', version })
    }).catch(err => {
      this.publish({ phase: 'error', error: (err as Error).message })
      throw err
    }).finally(() => { this.stopping = null })
    return this.stopping
  }
}
