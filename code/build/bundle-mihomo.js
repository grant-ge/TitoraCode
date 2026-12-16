// macOS arm64 network resources. Never reuse another application's installed core.
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { gunzipSync } = require('node:zlib')

const version = 'v1.19.35'
const rules = '7f884e9a477d37cc3b913c72d71ad0e29da674d7'
const raw = 'https://raw.githubusercontent.com/MetaCubeX/'
const files = [
  ['mihomo.gz', '82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7',
    'https://github.com/MetaCubeX/mihomo/releases/download/' + version + '/mihomo-darwin-arm64-' + version + '.gz'],
  ['LICENSE', '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986', raw + 'mihomo/' + version + '/LICENSE'],
  ['geoip-cn.mrs', 'fd433638fa52f50a68faa91e2899899f51c02cf31bb300a4720e976e2873147d', raw + 'meta-rules-dat/' + rules + '/geo/geoip/cn.mrs'],
  ['geosite-cn.mrs', '0b8c7c4d9773471991dd65737fdb16f3bf1baf2512c8b764d4c235318f01b7c6', raw + 'meta-rules-dat/' + rules + '/geo/geosite/cn.mrs'],
]

// Dev builds can reuse downloaded archives. A cache hit never bypasses the
// pinned hash check, and an explicit offline source never falls back to HTTP.
function archive(name, digest, url, cache, stage) {
  const checksum = data => createHash('sha256').update(data).digest('hex')
  if (process.env.TITORA_MIHOMO_ARCHIVES) {
    const data = readFileSync(join(process.env.TITORA_MIHOMO_ARCHIVES, name))
    if (checksum(data) !== digest) throw new Error('Checksum mismatch: ' + name)
    return data
  }
  const path = join(cache, name)
  try {
    const data = readFileSync(path)
    if (checksum(data) === digest) return data
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const data = execFileSync('curl', ['-fsSL', '--retry', '2', '--max-time', '300', url], { maxBuffer: 48 * 1024 * 1024 })
  if (checksum(data) !== digest) throw new Error('Checksum mismatch: ' + name)
  mkdirSync(cache, { recursive: true })
  const next = join(stage, 'archive')
  writeFileSync(next, data)
  renameSync(next, path)
  return data
}

module.exports = function bundleMihomo(resources) {
  const dir = join(resources, 'mihomo')
  mkdirSync(dir, { recursive: true })
  // Never truncate an executable that a running debug workspace may have
  // mapped. Validate the entire input set before publishing any new files.
  const stage = mkdtempSync(join(resources, '.mihomo-'))
  try {
    for (const [name, digest, url] of files) {
      const content = archive(name, digest, url, join(resources, '.archives'), stage)
      if (name === 'mihomo.gz') writeFileSync(join(stage, 'mihomo'), gunzipSync(content), { mode: 0o755 })
      else writeFileSync(join(stage, name), content)
    }
    writeFileSync(join(stage, 'sources.txt'), [
      'https://github.com/MetaCubeX/mihomo/tree/' + version,
      'https://github.com/MetaCubeX/meta-rules-dat/tree/' + rules,
      ...files.map(([, hash, url]) => hash + '  ' + url),
    ].join('\n'))
    const report = execFileSync(join(stage, 'mihomo'), ['-v'], { encoding: 'utf8', timeout: 5000 })
    if (!report.includes('Mihomo Meta ' + version + ' darwin arm64')) throw new Error('Unexpected Mihomo version')
    // Same-volume rename preserves open file handles on the previous inode.
    for (const name of [...files.slice(1).map(([name]) => name), 'sources.txt', 'mihomo']) {
      renameSync(join(stage, name), join(dir, name))
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
