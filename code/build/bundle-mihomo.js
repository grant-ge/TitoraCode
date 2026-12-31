// Never reuse another application's installed core.
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const { gunzipSync } = require('node:zlib')

const version = 'v1.19.35'
const manifest = require('./mihomo-resources.json')
const targets = {
  'darwin-arm64': {
    asset: 'darwin-arm64', report: 'darwin arm64', binary: manifest.mihomo,
    archive: '82964a173f0c8741e22cf361dd9b78da1e8840c02ec0a1af6b5aa849a684aed7',
  },
  'win32-x64': {
    asset: 'windows-amd64-v1', report: 'windows amd64', binary: manifest['windows-amd64'],
    archive: '41c6bb95874d4975a4438e7afbebbb148cfc3167bf81d421a7243ceb9a338962',
  },
  'linux-x64': {
    asset: 'linux-amd64-v1', report: 'linux amd64', binary: manifest['linux-amd64'],
    archive: '9380a643f794c115f4ac25ee6a78267e88992290222dea2b3e3523ae5e622ccb',
  },
}
const target = targets[process.platform + '-' + process.arch]
if (!target) throw new Error('Unsupported Mihomo platform')
const windows = process.platform === 'win32'
const executable = windows ? 'mihomo.exe' : 'mihomo'
const source = windows ? 'mihomo.zip' : 'mihomo.gz'
const rules = manifest.revision
const raw = 'https://raw.githubusercontent.com/MetaCubeX/'
const files = [
  [source, target.archive,
    'https://github.com/MetaCubeX/mihomo/releases/download/' + version + '/mihomo-' + target.asset + '-' + version + (windows ? '.zip' : '.gz')],
  ['LICENSE', '3972dc9744f6499f0f9b2dbf76696f2ae7ad8af9b23dde66d6af86c9dfb36986', raw + 'mihomo/' + version + '/LICENSE'],
  ['geoip-cn.mrs', manifest['geoip-cn.mrs'], raw + 'meta-rules-dat/' + rules + '/geo/geoip/cn.mrs'],
  ['geosite-cn.mrs', manifest['geosite-cn.mrs'], raw + 'meta-rules-dat/' + rules + '/geo/geosite/cn.mrs'],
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

// An offline build may have only the extracted, unsigned binary. Always
// verify its own pinned digest. A corrupt archive must still fail closed.
function engine(digest, url, cache, stage) {
  let binary
  try {
    const data = archive(source, digest, url, cache, stage)
    if (windows) {
      const zip = join(stage, 'core.zip')
      writeFileSync(zip, data)
      binary = execFileSync(join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xOf', zip], { maxBuffer: 64 * 1024 * 1024 })
    } else binary = gunzipSync(data)
  } catch (error) {
    if (!process.env.TITORA_MIHOMO_ARCHIVES || error.code !== 'ENOENT') throw error
    binary = readFileSync(join(process.env.TITORA_MIHOMO_ARCHIVES, executable))
  }
  if (createHash('sha256').update(binary).digest('hex') !== target.binary) throw new Error('Checksum mismatch: mihomo')
  return binary
}

module.exports = function bundleMihomo(resources) {
  const dir = join(resources, 'mihomo')
  mkdirSync(dir, { recursive: true })
  // Never truncate an executable that a running debug workspace may have
  // mapped. Validate the entire input set before publishing any new files.
  const stage = mkdtempSync(join(resources, '.mihomo-'))
  try {
    for (const [name, digest, url] of files) {
      const cache = join(resources, '.archives')
      if (name === source) writeFileSync(join(stage, executable), engine(digest, url, cache, stage), { mode: 0o755 })
      else writeFileSync(join(stage, name), archive(name, digest, url, cache, stage))
    }
    writeFileSync(join(stage, 'sources.txt'), [
      'https://github.com/MetaCubeX/mihomo/tree/' + version,
      'https://github.com/MetaCubeX/meta-rules-dat/tree/' + rules,
      ...files.map(([, hash, url]) => hash + '  ' + url),
    ].join('\n'))
    const report = execFileSync(join(stage, executable), ['-v'], { encoding: 'utf8', timeout: 5000 })
    if (!report.includes('Mihomo Meta ' + version + ' ' + target.report)) throw new Error('Unexpected Mihomo version')
    // Same-volume rename preserves open file handles on the previous inode.
    for (const name of [...files.slice(1).map(([name]) => name), 'sources.txt', executable]) {
      renameSync(join(stage, name), join(dir, name))
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
