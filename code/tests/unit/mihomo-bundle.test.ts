import { expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, openSync, fstatSync, closeSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const archives = process.env.TITORA_MIHOMO_ARCHIVES
it.skipIf(!archives || !['darwin-arm64', 'linux-x64'].includes(process.platform + '-' + process.arch))(
  'publishes a new Mihomo inode and rejects invalid rules before touching the active bundle', () => {
    const root = mkdtempSync(join(tmpdir(), 'titora-bundle-'))
    const bin = join(root, 'mihomo', 'mihomo')
    const bundle = (source: string) => execFileSync(process.execPath, [
      '-e', "require('./build/bundle-mihomo')(process.argv[1])", root,
    ], { env: { ...process.env, TITORA_MIHOMO_ARCHIVES: source }, timeout: 12000, stdio: 'pipe' })
    try {
      bundle(archives!)
      const original = openSync(bin, 'r')
      try {
        bundle(archives!)
        expect(statSync(bin).ino).not.toEqual(fstatSync(original).ino)
        expect(statSync(bin).size).toEqual(fstatSync(original).size)
      } finally { closeSync(original) }
      const active = statSync(bin).ino
      const rules = join(root, 'mihomo', 'geosite-cn.mrs')
      const previous = readFileSync(rules)
      const offline = join(root, 'offline')
      mkdirSync(offline)
      for (const name of ['LICENSE', 'geoip-cn.mrs', 'geosite-cn.mrs']) {
        copyFileSync(join(archives!, name), join(offline, name))
      }
      copyFileSync(bin, join(offline, 'mihomo'))
      writeFileSync(join(offline, 'geosite-cn.mrs'), 'damaged')
      expect(() => bundle(offline)).toThrow('Checksum mismatch: geosite-cn.mrs')
      writeFileSync(join(offline, 'geosite-cn.mrs'), previous)
      writeFileSync(join(offline, 'mihomo'), 'damaged')
      expect(() => bundle(offline)).toThrow('Checksum mismatch: mihomo')
      copyFileSync(bin, join(offline, 'mihomo'))
      writeFileSync(join(offline, 'mihomo.gz'), 'damaged')
      expect(() => bundle(offline)).toThrow('Checksum mismatch: mihomo.gz')
      expect(statSync(bin).ino).toBe(active)
      expect(readFileSync(rules).equals(previous)).toBe(true)
      expect(readdirSync(root).some(name => name.startsWith('.mihomo-'))).toBe(false)
    } finally { rmSync(root, { recursive: true, force: true }) }
  }, 30000,
)
