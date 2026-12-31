// Local-only subscription and simulated HTTP proxy exits for the real core.
const http = require('node:http')
const { spawn, execFileSync } = require('node:child_process')
const { once } = require('node:events')
const { createInterface } = require('node:readline')

// The page checks its own JS environment. No host code is injected into WebKit.
function browserPage(name, shared = false) {
  return '<!doctype html><title>TT-FAIL</title><script>' +
    'if (!window.api && !window.__TAURI_INTERNALS__ && !window.__TAURI__ && !window.webkit?.messageHandlers?.ipc && ' +
    'document.cookie.includes("titora_test=1") === ' + shared + ') {' +
    'document.cookie = "titora_test=1; path=/"; document.title = "TT-' + name + '" }</script>'
}

const servers = []
async function serve(handle) {
  const server = http.createServer(handle)
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return server
}

async function main() {
  const soak = process.env.TITORA_NETWORK_SOAK_SECONDS
  if (soak && (!/^\d+$/.test(soak) || Number(soak) < 15 || Number(soak) > 86400 || !process.env.TITORA_NETWORK_ONLY)) {
    throw Error('Use tauri:soak:network with 15 to 86400 seconds')
  }
  const projects = process.env.TITORA_SOAK_PROJECTS === '1'
  if (projects && !soak) throw Error('Use tauri:soak:projects')
  const proxies = []
  for (const [index, name] of ['Tokyo A', '新加坡 B', 'Offline', 'Bad gateway'].entries()) {
    // Let the WebView put the machine to sleep only after its manual probe
    // reaches the proxy. Never depend on a timer to order the two requests.
    let holdProbe = false
    let entered
    const probing = new Promise(resolve => { entered = resolve })
    const respond = (url, reply) => {
      if (url.endsWith('/arm-probe')) {
        holdProbe = true
        return reply(200, 'armed-712')
      }
      if (url.endsWith('/await-probe')) return probing.then(() => reply(200, 'pending-712'))
      if (holdProbe && url.endsWith('/ip')) {
        holdProbe = false
        entered()
        return
      }
      if (index === 3) return reply(502, '')
      if (url.endsWith('/browser')) return reply(200, browserPage(index === 0 ? 'TOKYO' : 'SINGAPORE'))
      if (url.includes('generate_204')) return setTimeout(() => reply(204, ''), 10)
      if (url.endsWith('/region')) return reply(200, JSON.stringify({ ip: '198.51.100.' + (index + 1), timezone: index ? 'Asia/Singapore' : 'Asia/Tokyo' }))
      if (url.endsWith('/ip')) return reply(200, '198.51.100.' + (index + 1))
      reply(404, '')
    }
    const proxy = await serve((req, res) => respond(req.url, (status, body) => {
      res.writeHead(status, { Connection: 'close', 'Content-Type': 'text/html' })
      res.end(body)
    }))
    proxy.on('connect', (req, socket) => {
      socket.on('error', () => {})
      // Keep the test install pending for the cancellation check. Never
      // forward the tunnel or return a certificate.
      if (req.url === 'registry.npmjs.org:443' || req.url === 'api.github.com:443') {
        socket.setTimeout(6000, () => socket.destroy())
        return
      }
      if (!/^(exit|delay)\.test:80$/.test(req.url)) return socket.destroy()
      socket.write('HTTP/1.1 200 OK\r\n\r\n')
      socket.once('data', data => respond(data.toString().split(' ')[1], (status, body) => {
        socket.end('HTTP/1.1 ' + status + ' Test\r\nConnection: close\r\nContent-Type: text/html\r\nContent-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body)
      }))
    })
    if (index === 2) proxy.prependListener('connection', socket => socket.destroy())
    proxies.push({ name, type: 'http', server: '127.0.0.1', port: proxy.address().port })
  }
  // Fixed proxy sequence: invalid candidate, accepted candidate, then a changed
  // exit on wake. A manual retry sees the original exit again.
  let alternateReads = 0
  let fixedChecks = 0
  const fixedIp = () => ++fixedChecks === 3 ? '203.0.113.9' : '203.0.113.8'
  const source = await serve((req, res) => {
    if (req.url === 'http://exit.test/region') return res.end('{"ip":"203.0.113.7","timezone":"Asia/Tokyo"}')
    if (req.url === 'http://exit.test/ip') return res.end(fixedIp())
    if (req.url === '/browser' || req.url === '/shared') {
      res.setHeader('Content-Type', 'text/html')
      return res.end(req.url === '/shared' ? browserPage('SHARED', true) : browserPage('ISOLATED'))
    }
    if (req.url === '/slow') return
    if (req.url === '/oversize') return res.end('a'.repeat(2097153))
    if (req.url === '/alternate') {
      alternateReads++
      if (alternateReads === 3) {
        res.writeHead(502)
        return res.end()
      }
      const entries = alternateReads === 2 ? [proxies[0]] : [proxies[1], proxies[0]]
      return res.end('proxies:\n' + entries.map(node => '  - ' + JSON.stringify(node)).join('\n'))
    }
    if (req.url === '/subscription') {
      return res.end('proxies:\n' + proxies.map(node => '  - ' + JSON.stringify(node)).join('\n'))
    }
    res.writeHead(404).end()
  })
  source.on('connect', (req, socket) => {
    socket.on('error', () => {})
    if (req.url !== 'exit.test:80') return socket.destroy()
    socket.write('HTTP/1.1 200 OK\r\n\r\n')
    socket.once('data', data => {
      const body = data.toString().startsWith('GET /region ') ? '{"ip":"203.0.113.7","timezone":"Asia/Tokyo"}' : fixedIp()
      socket.end('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: ' + body.length + '\r\n\r\n' + body)
    })
  })
  const metrics = soak && require('./processes.cjs').meter()
  const args = ['--locked', '--manifest-path', 'src-tauri/Cargo.toml']
  if (metrics) execFileSync('cargo', ['build', ...args], { stdio: 'inherit' })
  const env = projects ? { PATH: process.env.PATH, LANG: 'en_US.UTF-8', ...await require('./local-model.cjs')(serve) } : { ...process.env }
  if (!projects) delete env.TITORA_TEST_MODEL_PORT
  if (process.platform === 'linux' && !projects) {
    // Only fixtures can answer status queries. Never consult developer accounts.
    const fs = require('node:fs')
    const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'titora-cli-fixture-'))
    process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
    fs.writeFileSync(dir + '/codex', `#!/bin/sh
if [ "$1" = "--version" ]; then echo 'codex-cli 0.180.0'; exit 0; fi
[ "$*" = "login status" ] && [ -n "$https_proxy" ] && [ "$HTTPS_PROXY" = "$https_proxy" ] || exit 2
case "$TZ" in
  Asia/Tokyo) echo 'Logged in using ChatGPT' >&2 ;;
  Asia/Singapore) echo 'Not logged in' >&2; exit 1 ;;
  *) exit 2 ;;
esac
`, { mode: 0o700 })
    env.PATH = dir + ':' + env.PATH
  }
  if (process.platform === 'win32' && !projects) {
    const fs = require('node:fs')
    const path = require('node:path')
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'titora-cli-fixture-'))
    process.once('exit', () => fs.rmSync(dir, { recursive: true, force: true }))
    const bin = path.join(dir, 'node_modules/@openai/codex/bin')
    fs.mkdirSync(bin, { recursive: true })
    fs.writeFileSync(path.join(bin, 'codex.js'), `
const args = process.argv.slice(2).join(' ')
if (args === '--version') { console.log('codex-cli 0.180.0'); process.exit(0) }
if (args !== 'login status' || !process.env.HTTPS_PROXY) process.exit(2)
if (process.env.TZ === 'Asia/Tokyo') { console.error('Logged in using ChatGPT'); process.exit(0) }
if (process.env.TZ === 'Asia/Singapore') { console.error('Not logged in'); process.exit(1) }
process.exit(2)
`)
    const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'PATH'
    env[key] = dir + ';' + process.env.PATH
  }
  const child = spawn(metrics ? metrics.binary : 'cargo', metrics
    ? ['launch', require('node:path').resolve('src-tauri/target/debug/titora-desktop')]
    : ['run', ...args], {
    stdio: ['ignore', 'pipe', 'inherit'], env: {
      ...env, TITORA_NETWORK_ONLY: process.env.TITORA_NETWORK_ONLY, TITORA_NETWORK_SOAK_SECONDS: soak,
      SHELL: '/bin/sh', TITORA_TAURI_SMOKE: '1',
      TITORA_NETWORK_SMOKE: 'http://127.0.0.1:' + source.address().port,
    },
  })
  // macOS Quit can produce a zero exit status before the checks finish.
  let passed = false
  const lines = createInterface({ input: child.stdout })
  const report = soak && require('./tauri-samples.cjs')(lines, metrics, child.pid, projects)
  lines.on('line', line => {
    if (line.startsWith('PASS ')) passed = true
    if (!line.startsWith('STEP sample ')) console.log(line)
  })
  const [status] = await once(child, 'close')
  if (status === 0) {
    if (!passed) throw Error('Workspace exited before completing the test')
    if (report) report()
  }
  process.exitCode = status ?? 1
}

main().finally(() => servers.forEach(server => {
  server.closeAllConnections()
  server.close()
}))
