// Offline by default. Only --system-check contacts the home page's GeoJS service.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const output = resolve('release/titora-browser')
const args = process.argv.slice(2)
const binary = args.find(arg => !arg.startsWith('--')) || join(output, 'Titora Browser.app/Contents/MacOS/Titora Browser')
const measure = args.includes('--measure')
const live = args.includes('--system-check')
const geo = 'https://get.geojs.io/v1/ip/geo.json'

function referenceExit() {
  const settings = execFileSync('/usr/sbin/scutil', ['--proxy'], { encoding: 'utf8' })
  assert.match(settings, /\bHTTPSEnable : 1\s/)
  assert.match(settings, /\bHTTPSProxy : 127\.0\.0\.1\s/)
  const port = Number(settings.match(/\bHTTPSPort : (\d+)\s/)?.[1])
  assert.ok(port > 0 && port <= 65535)
  const response = execFileSync('/usr/bin/curl', ['-q', '-fsS', '--max-time', '12', '--noproxy', '',
    '--proxy', 'http://127.0.0.1:' + port, geo], { encoding: 'utf8', maxBuffer: 65536 })
  const ip = JSON.parse(response).ip
  assert.ok(isIP(ip))
  return ip
}
const meter = join(output, 'browser-meter')
if (measure) execFileSync('clang', ['-O2', 'tests/bench/processes.c', '-o', meter])

// Isolate the browser's macOS responsibility group from the proxy and test driver.
async function sample(pid, locale, tabs) {
  await sleep(2000)
  const samples = []
  for (let i = 0; i < 10; i++) {
    if (i) await sleep(600)
    const raw = execFileSync(meter, ['tauri', String(pid)], { encoding: 'utf8', timeout: 2000 })
    const rows = raw.trim().split('\n').map(line => line.split(' '))
    const members = rows.map(row => row[0] + '-' + row[2]).sort()
    if (i) assert.deepEqual(members, samples[0].members, 'Process group changed during sampling')
    const mib = rows.reduce((sum, row) => sum + Number(row[3]), 0) / 1024
    const cpuMs = rows.reduce((sum, row) => sum + Number(row[5]), 0)
    samples.push({ at: performance.now(), members, mib, cpuMs })
  }
  const first = samples[0]
  const last = samples.at(-1)
  const cpu = 100 * (last.cpuMs - first.cpuMs) / (last.at - first.at)
  const memory = samples.map(s => s.mib).sort((a, b) => a - b)
  const median = (memory[4] + memory[5]) / 2
  console.log(locale, tabs, 'tabs, median footprint', median.toFixed(1), 'MiB, mean CPU', cpu.toFixed(2) + '%')
}
const password = randomBytes(16).toString('hex')
const auth = 'Basic ' + Buffer.from('titora:' + password).toString('base64')
const visits = []
const proxy = createServer((req, res) => {
  if (req.headers['proxy-authorization'] !== auth) {
    res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="Titora"' })
    return res.end()
  }
  if (req.url === 'http://browser.test/window') {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
    return res.end('<title>Window</title>')
  }
  if (req.url !== 'http://browser.test/') {
    res.writeHead(404)
    return res.end()
  }
  visits.push(req.headers['accept-language']?.split(',')[0])
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
  res.end('<title>Fixture</title><script>window.initial = [navigator.language, Intl.DateTimeFormat().resolvedOptions().timeZone, Intl.DateTimeFormat().resolvedOptions().locale]</script>')
})
proxy.on('connect', (_, socket) => socket.destroy())

async function waitFor(fn, description) {
  for (let n = 0; n < 120; n++) {
    const result = await fn()
    if (result) return result
    await sleep(100)
  }
  throw Error('Timed out waiting for ' + description)
}

async function inspect(socket, chinese, zone, locale, system) {
  let seq = 0
  const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => reject(Error(method + ' timed out')), 6000)
    socket.onmessage = ({ data }) => {
      const reply = JSON.parse(data)
      if (reply.id !== id) return
      clearTimeout(timer)
      if (reply.error) reject(Error(method + ' failed'))
      else resolve(reply.result)
    }
    socket.send(JSON.stringify({ method, params, sessionId, id }))
  })
  const page = async title => {
    const target = await waitFor(async () => {
      const { targetInfos } = await call('Target.getTargets')
      return targetInfos.find(t => t.type === 'page' && (title === geo ? t.url === geo : t.title === title))
    }, title)
    const { sessionId } = await call('Target.attachToTarget', { targetId: target.targetId, flatten: true })
    const send = (method, args) => call(method, args, sessionId)
    const evaluate = async expression => (await send('Runtime.evaluate', { expression, returnByValue: true })).result.value
    return { send, evaluate }
  }
  const home = await page('Titora Browser')
  const fields = await waitFor(async () => {
    const data = await home.evaluate(`['heading', 'language', 'zone', 'network', 'status'].map(id => document.getElementById(id)?.textContent)`)
    return data?.every(Boolean) && data
  }, 'browser diagnostics')
  assert.equal(fields[0], chinese ? '浏览器环境' : 'Browser environment')
  assert.ok(fields[1].includes(locale))
  assert.equal(fields[2], zone)
  if (system) {
    assert.match(fields[3], /macOS proxy at startup|Default route at startup|Proxy unavailable at startup/)
    if (!live) return
    assert.match(fields[3], /macOS proxy at startup/)
    return async () => {
      const tab = await page(geo)
      const ip = await waitFor(async () => {
        const body = await tab.evaluate('document.body?.innerText')
        if (!body) return
        try { return JSON.parse(body).ip } catch { return undefined }
      }, 'GeoJS response')
      assert.ok(isIP(ip) && ip === referenceExit(), 'Browser and explicit system proxy exits differ')
      console.log('Passed GeoJS exit comparison (addresses omitted)')
    }
  }
  assert.match(fields[3], /Mihomo/)
  await home.evaluate('document.getElementById("refresh").click()')
  await waitFor(() => home.evaluate('!document.getElementById("refresh").disabled'), 'refresh')
  if (chinese) {
    await sleep(350)
    const shot = await home.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(join(output, 'home.png'), Buffer.from(shot.data, 'base64'))
  }
  return async open => {
    const tab = await page('Fixture')
    assert.deepEqual(await tab.evaluate('window.initial'), [locale, zone, locale])
    if (!chinese || measure) return
    await tab.evaluate('document.cookie = "shared=ok; path=/"')
    for (let i = 0; i < 5; ++i) await open({ url: 'http://browser.test/window' })
    await open({ url: 'http://browser.test/window', newWindow: true })
    const targets = await waitFor(async () => {
      const { targetInfos } = await call('Target.getTargets')
      const pages = targetInfos.filter(t => t.type === 'page')
      return pages.filter(t => t.title === 'Window').length === 6 && pages
    }, 'eight tabs across two windows')
    assert.equal(targets.length, 8)
    for (const t of targets.filter(t => t.title === 'Window')) {
      const { sessionId } = await call('Target.attachToTarget', { targetId: t.targetId, flatten: true })
      const { result } = await call('Runtime.evaluate', { expression: 'document.cookie' }, sessionId)
      assert.equal(result.value, 'shared=ok')
    }
    for (const target of targets.slice(0, -1)) await call('Target.closeTarget', { targetId: target.targetId })
    await waitFor(async () => (await call('Target.getTargets')).targetInfos.filter(t => t.type === 'page').length === 1, 'remaining window')
    await open({ url: '' })
    await open({ url: 'http://browser.test/window' })
  }
}

async function run(chinese, zone, locale, system = false) {
  const root = await mkdtemp(join(tmpdir(), 'titora-browser-'))
  const profile = join(root, 'profile')
  const flags = ['--titora-stdio', '--remote-debugging-port', '0']
  const browser = spawn(measure ? meter : binary, measure ? ['launch', binary, ...flags] : flags, {
    env: { HOME: root, CFFIXED_USER_HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin', TZ: zone },
    stdio: ['pipe', 'pipe', 'ignore']
  })
  let reply = ''
  browser.stdout.on('data', chunk => { reply = (reply + chunk).slice(-80) })
  browser.stdin.on('error', () => {})
  const exited = once(browser, 'exit')
  async function open(message) {
    reply = ''
    browser.stdin.write(JSON.stringify(message) + '\n')
    await waitFor(() => {
      assert.equal(browser.exitCode, null, 'companion exited before acknowledgement')
      return reply.endsWith('ready\n')
    }, 'ready')
  }
  let socket
  try {
    const route = system ? { port: 0, password: '' } : { port: proxy.address().port, password }
    await open({ profile, chinese, locale, url: '', fixture: true, ...route })
    const [port, path] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')
    socket = new WebSocket('ws://127.0.0.1:' + port + path)
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
    const checkTab = await inspect(socket, chinese, zone, locale, system)
    if (measure && !system) await sample(browser.pid, locale, 1)
    if (checkTab) {
      await open({ url: system ? geo : 'http://browser.test/' })
      await checkTab(open)
    }
    if (measure && !system) await sample(browser.pid, locale, 2)
    assert.deepEqual(visits.splice(0), system ? [] : [locale])
    socket.close()
    browser.stdin.end()
    await waitFor(() => browser.exitCode !== null || browser.signalCode, 'EOF shutdown')
    assert.deepEqual(await exited, [0, null])
    console.log('Passed', zone, locale, system ? 'system' : 'app proxy')
  } finally {
    socket?.close()
    if (browser.exitCode === null && !browser.signalCode) browser.kill('SIGKILL')
    await exited
    await rm(root, { recursive: true, force: true })
  }
}

proxy.listen(0, '127.0.0.1')
await once(proxy, 'listening')
try {
  await run(true, 'Asia/Tokyo', 'ja-JP')
  await run(false, 'America/Los_Angeles', 'en-US')
  await run(false, 'America/Los_Angeles', 'en-US', true)
} finally {
  proxy.closeAllConnections()
  proxy.close()
}
