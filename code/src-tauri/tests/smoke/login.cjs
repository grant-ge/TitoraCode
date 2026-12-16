// Offline CLI stand-in. This process owns its ephemeral callback listener.
const http = require('node:http')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const codex = process.argv[1] === 'codex'
const send = message => console.log(JSON.stringify(message))
const server = http.createServer((req, res) => {
  if (req.url.startsWith('/start?')) {
    res.setHeader('Content-Type', 'text/html')
    if (process.env.TITORA_TEST_HOLD_LOGIN) return res.end('Waiting for cancellation')
    return res.end('<script>if (!window.api && !window.__TAURI_INTERNALS__ && !document.cookie) setTimeout(() => location.replace("/return?state=mock"), 450)</script>')
  }
  if (req.url !== '/return?state=mock') return res.writeHead(404).end()
  res.end('OK', () => {
    if (codex) {
      send({ method: 'account/login/completed', params: { loginId: 'previous', success: false } })
      send({ method: 'account/login/completed', params: { loginId: 'current', success: true } })
    } else process.exit(0)
  })
})
server.listen(0, '127.0.0.1', () => {
  const authUrl = 'http://127.0.0.1:' + server.address().port + '/start?state=mock&test=private-login-fixture'
  if (!codex) {
    if (!process.env.BROWSER.endsWith('/open')) process.exit(3)
    spawn('open', [authUrl]).on('exit', status => { if (status) process.exit(4) })
    return
  }
  createInterface({ input: process.stdin }).on('line', line => {
    const { id, method, params } = JSON.parse(line)
    if (method === 'initialize') send({ id, result: {} })
    if (method === 'account/login/start' && params.type === 'chatgpt') {
      send({ id, result: { type: 'chatgpt', loginId: 'current', authUrl } })
    }
  })
})
