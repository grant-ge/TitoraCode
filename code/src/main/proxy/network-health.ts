import type { NetworkEnvironment } from '../../shared/network'

interface HealthOperations {
  running(): Promise<boolean>
  probe(expected: string, signal: AbortSignal): Promise<{ success: boolean; actualIp?: string | null }>
  reconnect(): Promise<void>
  publish(): void
}

/** One scheduler per desktop process. Only a healthy check re-arms auto recovery. */
export class NetworkHealth {
  alert: NetworkEnvironment['health']
  private route?: AbortController
  private expected = ''
  private retry?: NodeJS.Timeout
  private poll?: NodeJS.Timeout
  private probing = false
  private failures = 0
  private attempted = false
  private recovering = false

  constructor(private ops: HealthOperations) {}

  configure(enabled: boolean, expected = '') {
    this.route?.abort()
    this.route = undefined
    clearTimeout(this.retry)
    clearTimeout(this.poll)
    this.expected = expected
    this.probing = false
    this.failures = 0
    if (!this.recovering) {
      this.alert = undefined
      this.attempted = false
    }
    if (!enabled) return
    const route = this.route = new AbortController()
    let misses = 0
    const poll = async () => {
      const alive = await this.ops.running().catch(() => false)
      if (route.signal.aborted) return
      misses = alive ? 0 : misses + 1
      if (misses >= 2) void this.recover()
      if (!route.signal.aborted) this.poll = setTimeout(poll, 30000)
    }
    this.poll = setTimeout(poll, 30000)
    this.schedule(60000)
  }

  private schedule(delay: number) {
    clearTimeout(this.retry)
    this.retry = setTimeout(() => void this.check(), delay)
  }

  async check() {
    const signal = this.route?.signal
    if (!signal || this.probing || this.recovering) return
    this.probing = true
    const result = await this.ops.probe(this.expected, signal).catch(() => null)
    if (signal.aborted) return
    this.probing = false
    const mismatch = this.expected && result?.actualIp && result.actualIp !== this.expected
    if (result?.success && !mismatch) {
      this.alert = undefined
      this.attempted = false
      this.failures = 0
    } else if (mismatch || ++this.failures >= 3) {
      await this.recover()
      return
    } else if (this.failures === 2) this.alert = 'unstable'
    this.ops.publish()
    this.schedule(this.failures ? 15000 : 60000)
  }

  async recover() {
    if (!this.route || this.recovering) return
    if (this.attempted) {
      this.alert = 'failed'
      this.ops.publish()
      this.schedule(60000)
      return
    }
    this.attempted = this.recovering = true
    this.alert = 'recovering'
    this.ops.publish()
    try {
      await this.ops.reconnect()
      this.alert = undefined
    } catch {
      this.alert = 'failed'
    } finally {
      this.recovering = false
      this.ops.publish()
      if (this.route) this.schedule(15000)
    }
  }
}
