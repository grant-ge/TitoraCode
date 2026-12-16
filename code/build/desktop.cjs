// The bundled core currently targets Apple Silicon only. Keep the Rust
// workspace buildable on other platforms without fetching a macOS executable.
const { spawnSync } = require('node:child_process')
const { join } = require('node:path')

const mode = process.argv[2]
if (!['dev', 'build', 'pack'].includes(mode)) throw Error('Unknown desktop command')
const mac = process.platform === 'darwin'
const network = mac && process.arch === 'arm64'
const run = (command, args) => {
  const child = spawnSync(command, args, { stdio: 'inherit' })
  if (child.error) throw child.error
  if (child.status !== 0) process.exit(child.status ?? 1)
}

if (network && mode !== 'build') require('./bundle-mihomo')('dist/tauri-assets')
if (mode === 'dev') {
  run(process.execPath, [process.env.npm_execpath, 'run', 'tauri:ui'])
  run('cargo', ['run', '--locked', '--manifest-path', join('src-tauri', 'Cargo.toml')])
} else {
  const args = ['run', 'tauri:build', '--']
  if (mode === 'build') args.push('--no-bundle')
  else {
    if (network) args.push('--config', 'src-tauri/tauri.mihomo.conf.json')
    if (mac) args.push('--bundles', 'app')
    if (process.platform === 'win32') args.push('--bundles', 'nsis')
  }
  run(process.execPath, [process.env.npm_execpath, ...args])
}
