// Package the complete, integrity-checked upstream macOS arm64 distributions.
const { createHash } = require('node:crypto')
const { execFileSync } = require('node:child_process')
const { createReadStream, mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const packages = [
  {
    engine: 'claude', version: '2.1.337',
    url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-darwin-arm64/-/claude-code-darwin-arm64-2.1.337.tgz',
    sha512: '7cFftiaL0zheWdlM9h04yR2Zg437tc3990hrKCSdu4FU9qJowg1ZRzqCKdGMJZaP9k7kFIswltBHDoNk3iDAXQ==',
    bin: 'claude'
  },
  {
    engine: 'codex', version: '0.175.0',
    url: 'https://registry.npmjs.org/@openai/codex/-/codex-0.175.0-darwin-arm64.tgz',
    sha512: '+v4q0Nr+JAyyqrJGOcQGmJ64Tqcg7FK7bw2XnMNQQ6AGRxwaMUuXi4p9HUjfuC9C31ddnGrfVuiYftQq/QEQ1g==',
    bin: 'vendor/aarch64-apple-darwin/bin/codex'
  }
]

module.exports = async function bundleCli(resources) {
  const temp = mkdtempSync(join(tmpdir(), 'inkess-cli-'))
  try {
    for (const { engine, version, url, sha512, bin } of packages) {
      if (engine === 'claude' && process.env.TITORACODE_PUBLIC_BUILD === '1') continue
      const archive = join(process.env.INKESS_CLI_ARCHIVES || temp, engine + '.tgz')
      if (!process.env.INKESS_CLI_ARCHIVES) {
        execFileSync('curl', ['-fsSL', '--retry', '3', url, '-o', archive])
      }
      const hash = createHash('sha512')
      for await (const chunk of createReadStream(archive)) hash.update(chunk)
      if (hash.digest('base64') !== sha512) throw new Error(engine + ' archive checksum mismatch')

      const dest = join(resources, 'cli', engine)
      mkdirSync(dest, { recursive: true })
      execFileSync('tar', ['-xzf', archive, '--strip-components=1', '-C', dest])
      const reported = execFileSync(join(dest, bin), ['--version'], { encoding: 'utf8', timeout: 30000 })
      if (!reported.trim().split(/\s+/).includes(version)) throw new Error(engine + ' version mismatch')
      writeFileSync(join(dest, 'bundled.json'), JSON.stringify({ version, bin }))
    }
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
}
