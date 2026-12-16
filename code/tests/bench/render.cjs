// macOS foreground PTY regression probe. No account or external service.
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { createInterface } = require('node:readline')
const { copyFileSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { resolve } = require('node:path')
const assert = require('node:assert/strict')
const { report, renderPhases, scenarioOptions } = require('./render-report.cjs')
const { meter, total } = require('./processes.cjs')

const debug = process.argv.includes('--debug')
const compile = process.argv.includes('--compile')
const modes = process.argv.slice(2).filter(arg => arg !== '--debug' && arg !== '--compile')
if (!modes.length) modes.push('ipc', 'parser', 'view')
const rounds = Number(process.env.TITORA_RENDER_ROUNDS || 80)
const interval = Number(process.env.TITORA_RENDER_INTERVAL_MS || 350)
modes.forEach(scenarioOptions)
assert.ok(Number.isInteger(rounds) && rounds >= 15 && rounds <= 5000)
assert.ok(Number.isInteger(interval) && interval >= 300 && interval <= 10000)
const idleSeconds = Number(process.env.TITORA_RENDER_IDLE_SECONDS || 0)
const phases = renderPhases(rounds, idleSeconds)
const seconds = Math.ceil(rounds * interval / 1000) + 2 * idleSeconds
const metrics = meter()
const sandbox = mkdtempSync(resolve(tmpdir(), 'titora-probe-'))
process.once('exit', () => rmSync(sandbox, { recursive: true, force: true }))
const binary = resolve(sandbox, 'titora-desktop')

async function build() {
  const { build } = await import('vite')
  const frontendDist = mkdtempSync(resolve(tmpdir(), 'titora-render-'))
  let injected = false
  try {
    await build({
      configFile: 'vite.config.ts', logLevel: 'error', build: { outDir: frontendDist },
      plugins: [{
        name: 'terminal-probe', enforce: 'pre',
        transform(code, id) {
          if (id === resolve('src/renderer/views/terminal/viewport.ts')) {
            // Only the benchmark build can choose a policy or enable the historical limiter.
            const replacements = [
              ['selection = filterTerminalSelection(term, () => !!observer)',
                'selection = window.installRefreshPolicy(term, () => !!observer, filterTerminalSelection)'],
              ['beforeWrite(data: string) {', 'beforeWrite(data: string) { selection?.limit?.beforeWrite(data.length)'],
              ['function suspend() {', 'function suspend() { selection?.limit?.flush()'],
            ]
            for (const [marker, replacement] of replacements) {
              assert.equal(code.split(marker).length, 2, 'Missing or ambiguous viewport hook')
              code = code.replace(marker, replacement)
            }
            return code
          }
          if (id !== resolve('src/renderer/tauri/entry.ts')) return
          const marker = "await import('../main')"
          assert.ok(code.includes(marker))
          injected = true
          return code.replace(marker, "if (/^(ipc|parser|view|burst|fixed|switch|pinned|cold|paced):/.test(window.testLoad)) await import('../../../tests/bench/render.js')\n" + marker)
        },
      }],
    })
    assert.ok(injected)
    const args = debug ? [] : ['--release', '--config', 'profile.release.package.titora-desktop.debug-assertions=true']
    execFileSync('cargo', ['build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', ...args], {
      stdio: 'inherit',
      env: { ...process.env, TAURI_CONFIG: JSON.stringify({ build: { frontendDist } }) },
    })
    // Pin the tested executable across modes even if another build starts.
    copyFileSync(resolve('src-tauri/target', debug ? 'debug' : 'release', 'titora-desktop'), binary)
  } finally {
    rmSync(frontendDist, { recursive: true, force: true })
  }
}

async function run(scenario) {
  const { mode, refresh, echo, stage } = scenarioOptions(scenario)
  const home = mkdtempSync(resolve(sandbox, 'home-'))
  if (mode === 'burst') {
    execFileSync('clang', ['-Wall', '-Wextra', '-Werror', resolve(__dirname, 'burst.c'), '-o', resolve(home, 'burst')])
  }
  const child = spawn(metrics.binary, ['launch', binary], {
    stdio: ['pipe', 'pipe', 'inherit'], timeout: (110 + seconds * 2) * 1000,
    env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8', SHELL: '/bin/sh', HOME: home, CFFIXED_USER_HOME: home,
      TITORA_TEST_PASSIVE: process.env.TITORA_TEST_PASSIVE, TITORA_TAURI_SMOKE: '1',
      TITORA_TEST_PANEL: process.env.TITORA_TEST_PANEL,
      TITORA_TEST_IMMEDIATE: scenario === 'immediate' ? '1' : '0',
      TITORA_TEST_SAMPLE_ACK: '1', TITORA_TEST_LOAD: [mode, rounds, interval, idleSeconds, refresh, echo ? 'echo' : '', stage ?? ''].join(':'),
      TITORA_NETWORK_SOAK_SECONDS: String(seconds * 2) },
  })
  const closed = once(child, 'close')
  let pipeError
  child.stdin.on('error', error => { pipeError = error })
  const closeIndex = phases.indexOf('closed')
  const samples = []
  let passed = false
  let batchMs
  let identity, shells, writers
  // At most one compiler, outside the measured app process tree. Stop issuing
  // work on the last output sample or any failure. Never touch the Cargo build.
  let compiling = false
  let compiles = 0
  let compiler
  let compileError
  async function stress() {
    while (compiling) {
      const task = spawn('clang', ['-O2', '-fblocks', '-fobjc-arc', '-c',
        'src-tauri/src/browser/macos.m', '-o', resolve(sandbox, 'browser.o')],
      { timeout: 15000, stdio: ['ignore', 'ignore', 'inherit'] })
      const [status] = await once(task, 'close')
      assert.equal(status, 0, 'Concurrent compilation failed')
      compiles++
    }
  }
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line === 'PASS load') { passed = true; continue }
      if (line.startsWith('STEP batching ')) batchMs = Number(line.slice(14))
      if (!line.startsWith('STEP load ')) { console.log(line); continue }
      const [phase, frames, acks, nodes, renders, refreshedRows, bufferLines, first, last, visible, echoMs, front, smallFrames] = line.slice(10).split(' ')
      assert.equal(phase, phases[samples.length], 'Missing sample')
      if (compileError) throw compileError
      if (compile && phase === '10') {
        compiling = true
        compiler = stress().catch(error => { compileError = error })
      }
      if (Number(phase) === rounds) compiling = false
      const rows = metrics.snapshot(child.pid, mode, phase)
      const by = role => rows.filter(p => p.role === role)
      const size = role => total(by(role), 'footprint')
      const ids = role => by(role).map(p => p.pid + '/' + p.start).sort().join()
      identity ??= ids('web')
      assert.equal(ids('web'), identity, 'Renderer replaced')
      shells ??= ids('shell')
      const active = samples.length < closeIndex
      assert.equal(by('shell').length, active ? 2 : 0)
      if (active) assert.equal(ids('shell'), shells, 'Shell replaced')
      if (mode === 'burst') {
        writers ??= ids('burst')
        assert.equal(by('burst').length, active ? 2 : 0, 'Unexpected burst writer count')
        if (active) assert.equal(ids('burst'), writers, 'Burst writer replaced')
      }
      for (const shell of by('shell')) {
        const children = rows.filter(p => p.parent === shell.pid)
        assert.deepEqual(children.map(p => p.role), mode === 'burst' ? ['burst'] : [], 'Unexpected shell children')
      }
      const row = { phase, at: Math.round(performance.now()), frames: +frames, acks: +acks, nodes: +nodes,
        renders: +renders, refreshedRows: +refreshedRows, processes: rows.length,
        total: total(rows, 'footprint'), host: size('host'), web: size('web'), gpu: size('gpu'),
        net: size('net'), fds: rows[0].fds, hostCPU: Math.round(rows[0].cpu), webCPU: Math.round(total(by('web'), 'cpu')) }
      if (mode === 'burst' || mode === 'paced') Object.assign(row, { first: +first, last: +last, visible: +visible })
      if (echo) Object.assign(row, { echo: +echoMs, front: +front })
      if (stage === 'small') row.smallFrames = Number(smallFrames)
      row.bufferLines = Number(bufferLines)
      if (compile) row.compiles = compiles
      samples.push(row)
      const ack = Buffer.alloc(4)
      ack.writeUInt32BE(samples.length)
      child.stdin.write(ack)
      if (process.env.TITORA_RENDER_VERBOSE || !(Number(phase) % 10) || +phase === rounds) console.log(scenario, JSON.stringify(row))
    }
    const [status] = await closed
    if (pipeError) throw pipeError
    assert.equal(status, 0)
    assert.ok(passed)
    if (mode === 'burst') assert.equal(batchMs, scenario === 'immediate' ? 0 : 8)
    assert.equal(samples.length, phases.length)
  } finally {
    compiling = false
    if (child.exitCode === null && !child.signalCode) child.kill()
    await Promise.all([closed, compiler])
  }
  if (compileError) throw compileError
  const result = report(samples, { mode: scenario, debug, rounds, interval, idleSeconds, compile })
  console.log('RESULT', JSON.stringify({ ...result.summary, alerts: result.alerts }))
  return result.alerts
}

async function main() {
  await build()
  const alerts = []
  for (const mode of modes) alerts.push(...await run(mode))
  assert.ok(!alerts.length, 'Resource growth in ' + alerts.join(', '))
}

main().catch(error => { console.error(error); process.exitCode = 1 })
