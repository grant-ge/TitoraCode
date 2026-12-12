import { networkInterfaces } from 'node:os'
import type { DetectionSettings, ExitReport } from '../../shared/detection'

type Probe = (signal: AbortSignal, details: boolean, shellReady: (partial: ExitReport) => void) => Promise<ExitReport>

function interfaces() {
  try {
    return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
      (addresses ?? []).filter(a => !a.internal).map(a => name + '/' + a.address)
    ).sort().join(',')
  } catch { return '' }
}

export class NetworkMonitor {
  report: ExitReport | null = null
  private active = false
  private watch = false
  private controller?: AbortController
  private pending?: Promise<void>
  private launchReady?: Promise<void>
  private needsExit = false
  private timer?: NodeJS.Timeout
  private watcher?: NodeJS.Timeout
  private debounce?: NodeJS.Timeout

  constructor(private probe: Probe, private changed: () => void) {}

  get checking() { return !!this.pending || !!this.debounce }

  configure(available: boolean, settings: DetectionSettings) {
    const active = available && settings.consent === 'enabled'
    this.needsExit = active && (settings.matchLanguage || (settings.matchTimeZone && !settings.timeZone))
    const watch = active && settings.watch
    if (this.active === active && this.watch === watch) return
    if (this.active && active && !watch) {
      this.watch = false
      clearInterval(this.watcher)
      clearTimeout(this.timer)
      clearTimeout(this.debounce)
      this.debounce = undefined
      return
    }
    this.stop()
    this.active = active
    this.watch = watch
    if (!active) return
    if (watch) {
      let previous = interfaces()
      this.watcher = setInterval(() => {
        const current = interfaces()
        if (previous !== current) {
          previous = current
          this.networkChanged()
        }
      }, 5000)
    }
    void this.refresh()
  }

  networkChanged() {
    if (!this.watch) return
    this.invalidate()
    this.debounce = setTimeout(() => { void this.refresh() }, 2000)
    this.changed()
  }

  private invalidate() {
    clearTimeout(this.timer)
    clearTimeout(this.debounce)
    this.debounce = undefined
    this.controller?.abort()
    this.controller = undefined
    this.pending = undefined
    this.launchReady = undefined
    this.report = null
  }

  stop() {
    this.active = this.watch = false
    clearInterval(this.watcher)
    this.invalidate()
  }

  refresh(details = false): Promise<void> {
    if (!this.active) return Promise.resolve()
    if (this.pending) return this.pending
    clearTimeout(this.debounce)
    this.debounce = undefined
    clearTimeout(this.timer)
    const controller = new AbortController()
    this.controller = controller
    const timeout = setTimeout(() => controller.abort(), 3000)
    const aborted = new Promise<null>(resolve => controller.signal.addEventListener('abort', () => resolve(null), { once: true }))
    // A slow system proxy or optional diagnostic must not hold up a ready CLI.
    let release!: () => void
    this.launchReady = new Promise<void>(resolve => { release = resolve })
    let partial: ExitReport | undefined
    const shellReady = (snapshot: ExitReport) => {
      if (this.controller !== controller || controller.signal.aborted) return
      partial = snapshot
      if (!this.report) {
        this.report = snapshot
        this.changed()
      }
      release()
    }
    const task = Promise.race([this.probe(controller.signal, details, shellReady), aborted])
    this.pending = task.catch(() => null).then(result => {
      release()
      clearTimeout(timeout)
      if (this.controller !== controller) return
      this.report = result ?? partial ?? { checkedAt: Date.now(), shell: null, system: null, mismatch: false }
      this.controller = undefined
      this.pending = undefined
      if (this.watch) {
        const delay = this.report.shell?.timeZone && this.report.system ? 300000 : 30000
        this.timer = setTimeout(() => { void this.refresh() }, delay)
      }
      this.changed()
    })
    this.changed()
    return this.pending
  }

  async beforeLaunch() {
    if (!this.needsExit || this.report) return
    // A launch during interface debounce needs a fresh result now, within the same wait budget.
    if (this.debounce) void this.refresh()
    if (!this.launchReady) return
    let timer: NodeJS.Timeout | undefined
    await Promise.race([this.launchReady, new Promise<void>(resolve => { timer = setTimeout(resolve, 800) })])
    clearTimeout(timer)
  }
}
