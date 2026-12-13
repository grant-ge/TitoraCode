// node-pty 1.1.0 leaks a kqueue and two PTY descriptors per macOS spawn.
// Revisit this patch when changing the pinned dependency. See resource-lifecycle.test.ts.
const { execFileSync } = require('node:child_process')
const { readFileSync, existsSync } = require('node:fs')
const { dirname, join, resolve } = require('node:path')

if (process.platform === 'darwin') {
  const cwd = dirname(require.resolve('node-pty/package.json'))
  if (require('node-pty/package.json').version !== '1.1.0') throw new Error('Review the macOS PTY patch for this version')
  const source = join(cwd, 'src/unix/pty.cc')
  const input = readFileSync(join(__dirname, 'node-pty-darwin.patch'))
  if (!readFileSync(source, 'utf8').includes('ParentFd low[3]')) {
    execFileSync('patch', ['-p1', '-f', '-F', '0'], { cwd, input })
  }
  // node-pty uses Node-API. Prefer the local Node installation's headers for offline builds.
  const prefix = resolve(dirname(process.execPath), '..')
  const flags = existsSync(join(prefix, 'include/node/node_api.h')) ? [`--nodedir=${prefix}`] : []
  const gyp = require.resolve('node-gyp/bin/node-gyp.js', { paths: [dirname(require.resolve('@electron/rebuild'))] })
  execFileSync(process.execPath, [gyp, 'rebuild', ...flags], { cwd, stdio: 'inherit' })
  const native = require('node-pty/lib/utils').loadNativeModule('pty')
  if (!native.dir.includes('build/Release')) throw new Error('Failed to load patched PTY')
} else {
  const cli = join(dirname(require.resolve('@electron/rebuild')), 'cli.js')
  execFileSync(process.execPath, [cli, '-f', '-w', 'node-pty'], { stdio: 'inherit' })
}
