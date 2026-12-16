// macOS, local GUI session. The measurement helper never ships in the app.
const { execFileSync, spawn } = require('node:child_process')
const { createInterface } = require('node:readline')
const { once } = require('node:events')
const { join, resolve } = require('node:path')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { meter, total } = require('./processes.cjs')
const assert = require('node:assert/strict')

const metrics = meter()
const debug = process.argv.includes('--debug')
const binary = resolve('src-tauri/target', debug ? 'debug' : 'release', 'titora-desktop')
const sample = (engine, pid) => {
  const at = performance.now()
  const rows = metrics.read(engine, pid)
  const fds = execFileSync('/usr/sbin/lsof', ['-anP', '-p', String(pid), '-Ff'], { encoding: 'utf8' })
    .split('\n').filter(line => /^f\d+$/.test(line)).length
  return { at, rows, fds, footprint: total(rows, 'footprint') }
}

function reporter(engine, pid) {
  const phases = ['empty', 'idle', 'loaded', 'released', 'settled']
  const report = {}
  const rounds = []
  let start
  let previous
  let loadStart
  return step => {
    if (step === 'done' || step === 'repeat') {
      assert.deepEqual(Object.keys(report), step === 'repeat' ? phases.slice(0, -1) : phases)
      assert.equal(rounds.length, 10)
      assert.ok(report.released.hostFD <= report.empty.hostFD + 8, 'Host FD leak')
      assert.ok(report.released.count <= report.empty.count + 2, 'Unexpected process growth')
      const early = Math.max(...rounds.slice(1, 4))
      const growth = Math.min(...rounds.slice(-3)) - early
      const limit = 64 * 1024
      // A GC cycle can span several rounds. Keep burst warnings visible,
      // then compare retained memory at equivalent points after closing.
      if (growth >= limit) {
        console.warn(engine, 'load growth KiB', growth, 'sampled max KiB', Math.max(...rounds))
        const after = report.settled ?? report.released
        assert.ok(after.footprintKiB - early < limit, 'Footprint growth persisted after closing')
      }
      if (previous) {
        assert.ok(report.released.footprintKiB - previous.footprintKiB < limit, 'Residual growth across batches')
        assert.ok(report.released.hostFD <= previous.hostFD + 2, 'Residual descriptors across batches')
        assert.ok(report.released.count <= previous.count + 1, 'Residual processes across batches')
      }
      previous = report.released
      console.log(engine, 'PASS 6 terminals × 10 rounds × 30000 lines')
      if (step === 'repeat') {
        for (const phase of phases) delete report[phase]
        rounds.length = 0
      }
      return
    }
    const [name, stage, acknowledgements, units] = step.split(' ')
    const now = sample(engine, pid)
    const shells = now.rows.filter(r => r.role === 'shell').length
    assert.equal(shells, ['empty', 'released', 'settled'].includes(name) ? 0 : 6, 'Shell count at ' + step)
    if (name === 'round') {
      assert.equal(+stage, rounds.length + 1)
      rounds.push(now.footprint)
      if (rounds.length === 10) {
        // Exclude the short-lived generators. Compare only processes present
        // at both endpoints and ensure the host and renderer did not restart.
        const cpu = role => loadStart.rows.filter(row => row.role === role).reduce((sum, row) => {
          const end = now.rows.find(p => p.pid === row.pid && p.start === row.start)
          assert.ok(end, 'Process replaced under load: ' + role)
          return sum + end.cpu - row.cpu
        }, 0)
        assert.ok(+acknowledgements > 0 && +units >= 6 * 10 * 198890, 'Missing terminal acknowledgements')
        console.log(engine, 'work', JSON.stringify({
          acknowledgements: +acknowledgements, utf16Units: +units,
          elapsedMs: Math.round(now.at - loadStart.at),
          hostCpuMs: Math.round(cpu('host')),
          webCpuMs: Math.round(cpu('web')),
          sampledMaxKiB: Math.max(...rounds),
        }))
      }
      console.log(engine, step, 'footprintKiB', now.footprint, 'hostKiB', now.rows[0].footprint)
      return
    }
    if (stage === 'start') {
      start = now
      return
    }
    if (name === 'idle') loadStart = now
    const seconds = (now.at - start.at) / 1000
    assert.ok(seconds >= 3, 'Incomplete idle interval ' + name + ' ' + seconds)
    // Ignore PID reuse and reject changes to the measured population.
    const keys = snapshot => snapshot.rows.map(r => r.pid + ':' + r.start).sort()
    assert.deepEqual(keys(now), keys(start), 'Unstable process set during ' + name)
    const delta = field => total(now.rows, field) - total(start.rows, field)
    report[name] = {
      count: now.rows.length, hostFD: now.fds, footprintKiB: now.footprint,
      hostKiB: now.rows[0].footprint,
      webContentKiB: total(now.rows.filter(r => r.role === 'web'), 'footprint'),
      cpuPercent: +(delta('cpu') / (10 * seconds)).toFixed(2),
      interruptWakeupsPerSec: +(delta('wakeups') / seconds).toFixed(1),
    }
    console.log(engine, name, JSON.stringify(report[name]))
  }
}

async function tauri(mode) {
  const recovery = mode === 'crash' || mode === 'background'
  const home = recovery ? mkdtempSync(join(tmpdir(), 'titora-recovery-')) : null
  const env = home ? {
    PATH: process.env.PATH, LANG: 'en_US.UTF-8', HOME: home, CFFIXED_USER_HOME: home,
    TITORA_TEST_PASSIVE: process.env.TITORA_TEST_PASSIVE,
  } : process.env
  const child = spawn(metrics.binary, ['launch', binary], {
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...env, SHELL: '/bin/sh', TITORA_TAURI_SMOKE: '1', TITORA_TEST_LOAD: mode },
    timeout: 110000,
  })
  const closed = once(child, 'close')
  const report = reporter('tauri', child.pid)
  const actions = []
  let shell, content
  const background = step => {
    const rows = metrics.snapshot(child.pid, mode, step)
    const ids = role => rows.filter(r => r.role === role).map(r => r.pid + '/' + r.start).sort()
    const web = ids('web')
    const shells = ids('shell')
    content ??= web
    assert.deepEqual(web, content, 'Renderer replaced during hide/show')
    assert.equal(shells.length, { ready: 2, restored: 1, released: 0 }[step], 'Unexpected live shells')
    if (step === 'ready') shell = shells
    if (step === 'restored') assert.ok(shell.includes(shells[0]), 'Original shell was replaced')
    console.log('BACKGROUND', step, 'shells', shells.length, 'hostFD', rows[0].fds)
  }
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      if (line === 'PASS load') {
        actions.push('done')
        if (!recovery) report('done')
      } else if (line.startsWith('STEP load ')) {
        const step = line.slice('STEP load '.length)
        actions.push(step)
        if (mode === 'background') background(step)
        else if (!recovery) report(step)
        else if (step.startsWith('terminate ')) {
          assert.equal(step, 'terminate ' + (actions.length - 1))
          assert.ok(actions.length <= 2 && child.exitCode === null)
          // No user browser windows are present. Only signal the sole WebContent
          // process attributed to our isolated host. Never select one by name alone.
          const web = metrics.read('tauri', child.pid).filter(r => r.role === 'web')
          assert.equal(web.length, 1)
          assert.ok(web[0].pid > 1 && web[0].pid !== child.pid)
          process.kill(web[0].pid, 'SIGKILL')
        }
      } else console.log(line)
    }
    const [status] = await closed
    assert.equal(status, 0)
    assert.equal(actions.at(-1), 'done')
    if (mode === 'background') {
      assert.deepEqual(actions, ['ready', 'restored', 'released', 'done'])
      console.log('PASS hidden job, window restore, exit status, live shell and cleanup')
    }
    if (mode === 'repeat') assert.equal(actions.filter(step => step === 'repeat').length, 1)
    if (mode === 'crash') {
      assert.deepEqual(actions, ['terminate 0', 'terminate 1', 'manual', 'done'])
      console.log('PASS automatic recovery, native retry and PTY continuity after two WebContent exits with sessionStorage disabled')
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill()
    await closed
    if (home) rmSync(home, { recursive: true, force: true })
  }
}

async function main() {
  const mode = process.argv[2] || 'all'
  if (!['crash', 'recovery', 'tauri', 'repeat', 'all'].includes(mode)) throw Error('Unknown benchmark')
  const args = debug ? [] : ['--release', '--config', 'profile.release.package.titora-desktop.debug-assertions=true']
  execFileSync('cargo', ['build', '--locked', '--manifest-path', 'src-tauri/Cargo.toml', ...args], { stdio: 'inherit' })
  if (mode === 'recovery') {
    await tauri('background')
    await tauri('crash')
    return
  }
  if (mode === 'all' || mode === 'crash') await tauri('crash')
  if (mode !== 'crash') await tauri(mode === 'repeat' ? mode : 'load')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
