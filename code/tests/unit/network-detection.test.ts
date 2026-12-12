import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultDetection, validTimeZone, type ExitReport } from '../../src/shared/detection'
import { systemEnvironment } from '../../src/shared/network'
import { resolveEnvironment, validateDetection } from '@main/proxy/environment-resolver'
import { parseLocation, supportedLocale } from '@main/proxy/ip-geolocation'
import { detectNetwork } from '@main/proxy/network-detector'
import { NetworkMonitor } from '@main/proxy/network-monitor'

vi.mock('electron', () => ({ session: {} }))
const smart = { ...defaultDetection, consent: 'enabled' as const }
const system = { TZ: 'Asia/Shanghai', LANG: 'zh_CN.UTF-8', LC_ALL: '', LC_CTYPE: 'zh_CN.UTF-8' }
const raw = { ip: '203.0.113.76', country_code: 'US', timezone: 'America/Los_Angeles', city: 'Los Angeles' }
const location = parseLocation(raw, 100).location
const report: ExitReport = { shell: location, system: null, mismatch: false, checkedAt: 1, locale: 'en_US.UTF-8' }

describe('system network environment', () => {
  it('matches the Shell time zone, keeps language by default and allows a manual override', () => {
    expect(resolveEnvironment(systemEnvironment, system, report, smart).values)
      .toEqual({ ...system, TZ: 'America/Los_Angeles' })
    expect(resolveEnvironment(systemEnvironment, system, report, {
      ...smart, matchLanguage: true, timeZone: 'America/Denver',
    }).values).toMatchObject({ TZ: 'America/Denver', LANG: 'en_US.UTF-8' })
    expect(resolveEnvironment(systemEnvironment, system, report, { ...smart, matchTimeZone: false }).values).toEqual(system)
    expect(resolveEnvironment(systemEnvironment, system, report, defaultDetection).values).toEqual(system)
    expect(resolveEnvironment(systemEnvironment, system, { ...report, shell: null, system: location }, smart).values).toEqual(system)
    expect(resolveEnvironment({ ...systemEnvironment, enabled: true, region: 'jp' }, system, report, smart).values.TZ).toBe('Asia/Tokyo')
  })

  it('only changes identity for an effective locale change', () => {
    const resolve = (value: ExitReport) => resolveEnvironment(systemEnvironment, system, value, smart).effective.key
    expect(resolve({ ...report, shell: { ...location, maskedIp: '200.***.***.1' } })).toBe(resolve(report))
    expect(resolve({ ...report, shell: { ...location, timeZone: 'America/New_York' } })).not.toBe(resolve(report))
  })

  it('accepts only valid IANA zones and installed locales', () => {
    expect(validTimeZone('Australia/Adelaide')).toBe(true)
    expect(validateDetection({ ...smart, timeZone: 'asia/tokyo' }).timeZone).toBe('Asia/Tokyo')
    for (const zone of ['GMT+3', 'US/NoSuchCity', 'Asia/Tokyo|PATH=other', 123]) {
      expect(validTimeZone(zone)).toBe(false)
      expect(() => validateDetection({ ...smart, timeZone: zone as string })).toThrow()
    }
    expect(supportedLocale('JP', ['ja_JP.utf8'])).toBe('ja_JP.utf8')
    expect(supportedLocale('JP', ['en_US.UTF-8'])).toBeUndefined()
    expect(() => parseLocation({ ...raw, ip: 'invalid' }, 0)).toThrow()
  })

  it('compares both paths, masks addresses and only checks other targets on request', async () => {
    const read = vi.fn(async (kind: string) => {
      if (kind === 'alternate') return 'ip=192.0.2.9\nloc=JP\n'
      if (kind === 'system') return JSON.stringify({ ...raw, ip: '192.0.2.10' })
      if (kind === 'ipv6') return JSON.stringify({ ...raw, ip: '2001:db8:1234::99' })
      return JSON.stringify(raw)
    })
    const signal = new AbortController().signal
    const basic = await detectNetwork(signal, false, read)
    expect(read).toHaveBeenCalledTimes(2)
    expect(basic.mismatch).toBe(true)
    const full = await detectNetwork(signal, true, read)
    expect(full.diagnostics).toMatchObject({ different: true, ipv6: { family: 6 }, ipv4: { family: 4 } })
    for (const ip of [raw.ip, '192.0.2.10', '2001:db8:1234::99', '192.0.2.9']) expect(JSON.stringify(full)).not.toContain(ip)
  })
})

describe('detection lifecycle', () => {
  afterEach(() => vi.useRealTimers())
  it('does not probe before consent, coalesces refresh and discards late results on takeover', async () => {
    let finish!: (value: ExitReport) => void
    const probe = vi.fn(() => new Promise<ExitReport>(resolve => { finish = resolve }))
    const monitor = new NetworkMonitor(probe, vi.fn())
    monitor.configure(true, defaultDetection)
    await monitor.refresh()
    expect(probe).not.toHaveBeenCalled()
    monitor.configure(true, smart)
    const pending = monitor.refresh()
    expect(monitor.refresh()).toBe(pending)
    expect(probe).toHaveBeenCalledOnce()
    monitor.configure(false, smart)
    finish(report)
    await pending
    expect(monitor.report).toBeNull()
    monitor.stop()
  })

  it('releases new Shells as soon as the CLI is ready even if the system proxy stalls', async () => {
    vi.useFakeTimers()
    let ready!: (partial: ExitReport) => void
    const monitor = new NetworkMonitor((_signal, _details, shellReady) => {
      ready = shellReady
      return new Promise(() => {})
    }, vi.fn())
    monitor.configure(true, smart)
    const launched = vi.fn()
    void monitor.beforeLaunch().then(launched)
    ready(report)
    await vi.advanceTimersByTimeAsync(10)
    expect(launched).toHaveBeenCalledOnce()
    expect(monitor.checking).toBe(true)
    expect(monitor.report?.shell?.timeZone).toBe(raw.timezone)
    await vi.advanceTimersByTimeAsync(3000)
    expect(monitor.checking).toBe(false)
    expect(monitor.report?.shell?.timeZone).toBe(raw.timezone)
    monitor.stop()
    ready(report)
    expect(monitor.report).toBeNull()
  })

  it('keeps the current report without probing again when automatic refresh is turned off', async () => {
    vi.useFakeTimers()
    const probe = vi.fn(async () => report)
    const monitor = new NetworkMonitor(probe, vi.fn())
    monitor.configure(true, smart)
    await monitor.refresh()
    monitor.configure(true, { ...smart, watch: false })
    monitor.networkChanged()
    await vi.advanceTimersByTimeAsync(360000)
    expect(probe).toHaveBeenCalledOnce()
    expect(monitor.report).toEqual(report)
    await monitor.refresh()
    expect(probe).toHaveBeenCalledTimes(2)
    monitor.stop()
  })

  it('checks immediately when a terminal is opened during network debounce', async () => {
    vi.useFakeTimers()
    const probe = vi.fn(async () => report)
    const monitor = new NetworkMonitor(probe, vi.fn())
    monitor.configure(true, smart)
    await monitor.refresh()
    monitor.networkChanged()
    expect(monitor.report).toBeNull()
    await monitor.beforeLaunch()
    expect(monitor.report).toEqual(report)
    await vi.advanceTimersByTimeAsync(2000)
    expect(probe).toHaveBeenCalledTimes(2)
    monitor.stop()
  })

  it('bounds first launch, times out, retries, debounces changes and stops when disabled', async () => {
    vi.useFakeTimers()
    const probe = vi.fn(async () => ({ ...report, system: location }))
    probe.mockImplementationOnce(() => new Promise(() => {}))
    const monitor = new NetworkMonitor(probe, vi.fn())
    monitor.configure(true, smart)
    const started = vi.fn()
    void monitor.beforeLaunch().then(started)
    await vi.advanceTimersByTimeAsync(799)
    expect(started).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(started).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(2200)
    expect(monitor.report?.shell).toBeNull()
    await vi.advanceTimersByTimeAsync(30000)
    expect(monitor.report?.shell?.timeZone).toBe(raw.timezone)
    monitor.networkChanged()
    monitor.networkChanged()
    await vi.advanceTimersByTimeAsync(2000)
    expect(probe).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(300000)
    expect(probe).toHaveBeenCalledTimes(4)
    monitor.configure(true, { ...smart, consent: 'disabled' })
    expect(monitor.report).toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
})
