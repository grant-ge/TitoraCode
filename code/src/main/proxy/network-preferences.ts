import type { DetectionSettings } from '../../shared/detection'
import { validateDetection } from './environment-resolver'
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'fs'
import { randomUUID } from 'crypto'
import { isIP } from 'net'
import { decrypt, encrypt } from '../utils/crypto'
import { REGION_ENV, type NetworkProfile } from '../../shared/network'

export interface NetworkPreferences {
  detection?: DetectionSettings
  lastGood?: NetworkProfile
  enabled: boolean
  profile: NetworkProfile | null
}

export function validateNetworkProfile(input: NetworkProfile): NetworkProfile {
  if (!input || typeof input.useHelper !== 'boolean' || !Object.hasOwn(REGION_ENV, input.region)) {
    throw new Error('Invalid network settings')
  }
  const { region, useHelper } = input
  const proxyUrl = input.proxyUrl.trim()
  const tunnelUrl = input.tunnelUrl.trim()
  const exitIp = input.exitIp.trim()
  if (!proxyUrl || proxyUrl.length > 2048 || !['socks:', 'socks5:', 'https:', 'http:'].includes(new URL(proxyUrl).protocol)) {
    throw new Error('Enter a SOCKS5/HTTP proxy or an HTTPS subscription URL')
  }
  if (tunnelUrl && (tunnelUrl.length > 2048 || !['https:', 'http:'].includes(new URL(tunnelUrl).protocol))) {
    throw new Error('Invalid tunnel subscription URL')
  }
  if (exitIp && isIP(exitIp) !== 4) throw new Error('Invalid expected IPv4 address')
  return { proxyUrl, tunnelUrl, exitIp, region, useHelper }
}

export function readNetworkPreferences(path: string): NetworkPreferences {
  if (!existsSync(path)) return { enabled: false, profile: null }
  const decoded = decrypt(readFileSync(path, 'utf8'))
  if (!decoded) throw new Error('Cannot read saved network settings')
  const saved = JSON.parse(decoded) as NetworkPreferences
  if (typeof saved?.enabled !== 'boolean') throw new Error('Invalid saved network settings')
  const profile = saved.profile ? validateNetworkProfile(saved.profile) : null
  const prefs: NetworkPreferences = { enabled: saved.enabled, profile }
  if (saved.lastGood) prefs.lastGood = validateNetworkProfile(saved.lastGood)
  if (saved.detection) {
    try { prefs.detection = validateDetection(saved.detection) } catch { /* require fresh consent */ }
  }
  return prefs
}

export function saveNetworkPreferences(path: string, value: NetworkPreferences): void {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, encrypt(JSON.stringify(value)), { mode: 0o600, flag: 'wx' })
    renameSync(temporary, path)
  } finally {
    rmSync(temporary, { force: true })
  }
}
