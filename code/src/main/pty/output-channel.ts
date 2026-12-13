// Each terminal owns its queue. Count UTF-16 units on both sides of IPC.
const HIGH_WATER = 128 * 1024
const LOW_WATER = 32 * 1024
const REPLAY_LIMIT = 32 * 1024

export class OutputChannel {
  private pending = ''
  private sent = ''
  private recent = ''
  private subscriber: string | null = null
  private background = false
  private truncated = false
  private paused = false
  private timer?: NodeJS.Timeout

  constructor(
    private readonly send: (token: string, data: string) => void,
    private readonly pause: () => void,
    private readonly resume: () => void,
  ) {}

  // A closed workspace has no consumer to acknowledge writes.
  keepTail() {
    this.detach()
    this.background = true
    const data = this.recent + this.sent + this.pending
    this.sent = this.pending = this.recent = ''
    this.push(data)
    if (this.paused) {
      this.paused = false
      this.resume()
    }
  }

  push(data: string) {
    if (this.background) {
      this.truncated ||= this.recent.length + data.length > REPLAY_LIMIT
      this.recent = (this.recent + data).slice(-REPLAY_LIMIT)
      return
    }
    this.pending += data
    if (!this.paused && this.pending.length + this.sent.length >= HIGH_WATER) {
      this.paused = true
      this.pause()
    }
    if (this.subscriber && !this.timer) this.timer = setTimeout(() => this.flush(), 4)
  }

  attach(token: string) {
    if (this.subscriber === token) return
    this.background = false
    this.pending = (this.truncated ? '[Earlier terminal output truncated]\r\n' : '') + this.recent + this.sent + this.pending
    this.sent = ''
    this.recent = ''
    this.truncated = false
    this.subscriber = token
    this.flush()
  }

  detach(token?: string) {
    if (token && token !== this.subscriber) return
    this.subscriber = null
    clearTimeout(this.timer)
    this.timer = undefined
  }

  acknowledge(token: string, count: number) {
    if (token !== this.subscriber || !Number.isSafeInteger(count) || count <= 0 || count > this.sent.length) return
    this.recent = (this.recent + this.sent.slice(0, count)).slice(-REPLAY_LIMIT)
    this.sent = this.sent.slice(count)
    if (this.paused && this.sent.length + this.pending.length <= LOW_WATER) {
      this.paused = false
      this.resume()
    }
  }

  flush() {
    clearTimeout(this.timer)
    this.timer = undefined
    if (!this.subscriber || !this.pending) return
    const data = this.pending
    this.sent += data
    this.pending = ''
    this.send(this.subscriber, data)
  }
}
