import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { defaultDetection } from '../../src/shared/detection'
import { readNetworkPreferences, saveNetworkPreferences, validateNetworkProfile } from '@main/proxy/network-preferences'

vi.mock('@main/subscription/device-id', () => ({ getDeviceId: () => 'fixture-device' }))

const directory = mkdtempSync(join(tmpdir(), 'inkess-prefs-'))
const path = join(directory, 'network-settings.enc')
const profile = {
  proxyUrl: 'socks5://user:secret@example.test:1080', region: 'jp', exitIp: '192.0.2.4', tunnelUrl: '', useHelper: false,
}

describe('account-independent network preferences', () => {
  afterAll(() => rmSync(directory, { recursive: true, force: true }))
  afterEach(() => rmSync(path, { force: true }))

  it('starts with the system network and restores only its own encrypted settings', () => {
    expect(readNetworkPreferences(path)).toEqual({ enabled: false, profile: null })
    saveNetworkPreferences(path, { enabled: true, profile })
    expect(readFileSync(path, 'utf8')).not.toContain('secret')
    expect(readNetworkPreferences(path)).toEqual({ enabled: true, profile })
    saveNetworkPreferences(path, { enabled: false, profile })
    expect(readNetworkPreferences(path)).toEqual({ enabled: false, profile })
  })

  it('preserves the encrypted last successful route when another draft is saved', () => {
    const draft = { ...profile, proxyUrl: 'socks5://other.test:1080' }
    saveNetworkPreferences(path, { enabled: false, profile: draft, lastGood: profile })
    expect(readFileSync(path, 'utf8')).not.toContain('secret')
    expect(readNetworkPreferences(path)).toEqual({ enabled: false, profile: draft, lastGood: profile })
  })

  it('restores opt-in independently of a proxy and ignores invalid detection settings', () => {
    const detection = { ...defaultDetection, consent: 'enabled' as const, timeZone: 'Asia/Tokyo' }
    saveNetworkPreferences(path, { enabled: false, profile: null, detection })
    expect(readFileSync(path, 'utf8')).not.toContain('Asia/Tokyo')
    expect(readNetworkPreferences(path).detection).toEqual(detection)
    saveNetworkPreferences(path, { enabled: false, profile, detection: { ...detection, timeZone: 'invalid' } })
    expect(readNetworkPreferences(path)).toEqual({ enabled: false, profile })
  })

  it('rejects invalid routes before changing the active connection', () => {
    expect(validateNetworkProfile(profile)).toEqual(profile)
    for (const patch of [{ exitIp: '999.1.2.3' }, { region: 'unknown' }, { proxyUrl: 'file:///tmp' }, { tunnelUrl: 'file:///tmp' }]) {
      expect(() => validateNetworkProfile({ ...profile, ...patch })).toThrow()
    }
  })

  it('rejects damaged or plaintext credentials', () => {
    writeFileSync(path, JSON.stringify({ enabled: true, profile }))
    expect(() => readNetworkPreferences(path)).toThrow()
  })
})
