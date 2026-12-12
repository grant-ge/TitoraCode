import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { session } from 'electron'
import { buildCleanEnv } from '../utils/clean-env'
import { parseLocation, parseTrace, supportedLocale, type Observation } from './ip-geolocation'
import type { ExitReport } from '../../shared/detection'

const run = promisify(execFile)
const geoUrl = 'https://get.geojs.io/v1/ip/geo.json'
const traceUrl = 'https://www.cloudflare.com/cdn-cgi/trace'
const maxBytes = 16 * 1024

// Separate in-memory Chromium session follows the OS proxy/PAC, without workspace cookies.
async function systemRequest(signal: AbortSignal) {
  const isolated = session.fromPartition('network-detection', { cache: false })
  await isolated.setProxy({ mode: 'system' })
  await isolated.closeAllConnections()
  signal.throwIfAborted()
  const response = await isolated.fetch(geoUrl, {
    signal, credentials: 'omit', redirect: 'error', cache: 'no-store',
  })
  if (!response.ok || !response.body) throw new Error('System probe unavailable')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > maxBytes) throw new Error('Response too large')
      chunks.push(value)
    }
    return Buffer.concat(chunks).toString('utf8')
  } finally { await reader.cancel() }
}

// Match the clean CLI launch environment. Never source user shell scripts or read .curlrc.
async function shellRequest(signal: AbortSignal, kind: 'shell' | 'ipv4' | 'ipv6' | 'alternate') {
  const curl = process.platform === 'win32'
    ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'curl.exe') : '/usr/bin/curl'
  const args = ['-q', '--silent', '--fail', '--max-time', '3']
  if (kind === 'ipv4' || kind === 'ipv6') args.push(kind === 'ipv4' ? '-4' : '-6')
  args.push(kind === 'alternate' ? traceUrl : geoUrl)
  const { stdout } = await run(curl, args, {
    env: buildCleanEnv(), timeout: 3000, signal, maxBuffer: maxBytes, windowsHide: true,
  })
  return stdout
}

type Path = 'system' | 'shell' | 'ipv4' | 'ipv6' | 'alternate'
export type ReadExit = (path: Path, signal: AbortSignal) => Promise<string>

const readExit: ReadExit = (path, signal) =>
  path === 'system' ? systemRequest(signal) : shellRequest(signal, path)

async function observe(kind: Path, signal: AbortSignal, read: ReadExit) {
  const start = Date.now()
  // A slow system proxy or missing IPv6 must not discard a healthy Shell response.
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(2700)])
  try {
    const text = await Promise.race([
      read(kind, timeout),
      new Promise<null>(resolve => timeout.addEventListener('abort', () => resolve(null), { once: true })),
    ])
    if (!text) return null
    const elapsed = Date.now() - start
    return kind === 'alternate' ? parseTrace(text, elapsed) : parseLocation(JSON.parse(text), elapsed)
  } catch { return null } // Never log raw responses or child-process errors.
}

let installed: string[] | undefined
async function localeFor(country: string, signal: AbortSignal) {
  if (process.platform === 'win32') {
    const language = new Intl.Locale('und-' + country).maximize().language
    if (!Intl.DateTimeFormat.supportedLocalesOf([language + '-' + country]).length) return
    return language + '_' + country + '.UTF-8'
  }
  installed ??= (await run('/usr/bin/locale', ['-a'], { timeout: 500, signal })).stdout.split(/\r?\n/)
  return supportedLocale(country, installed)
}

export async function detectNetwork(signal: AbortSignal, details: boolean, read = readExit,
  shellReady?: (partial: ExitReport) => void): Promise<ExitReport> {
  const cli = observe('shell', signal, read).then(async shell => {
    const locale = shell ? await localeFor(shell.location.country, signal).catch(() => undefined) : undefined
    if (shell) shellReady?.({ shell: shell.location, system: null, locale, mismatch: false, checkedAt: Date.now() })
    return { shell, locale }
  })
  const [{ shell, locale }, system, ipv4, ipv6, alternate] = await Promise.all([
    cli, observe('system', signal, read),
    details ? observe('ipv4', signal, read) : null, details ? observe('ipv6', signal, read) : null,
    details ? observe('alternate', signal, read) : null,
  ])
  const differs = (a: Observation | null, b: Observation | null) => !!a && !!b &&
    (a.location.country !== b.location.country || (a.location.family === b.location.family && a.address !== b.address)
      || !!(a.location.timeZone && b.location.timeZone && a.location.timeZone !== b.location.timeZone))
  return {
    shell: shell?.location ?? null, system: system?.location ?? null,
    mismatch: differs(shell, system), checkedAt: Date.now(), locale: locale || undefined,
    diagnostics: details ? {
      ipv4: ipv4?.location ?? null, ipv6: ipv6?.location ?? null, alternate: alternate?.location ?? null,
      different: differs(ipv4, ipv6) || differs(shell, alternate),
    } : undefined,
  }
}
