// Headless Playwright WebKit on macOS. Only the test host and its own
// WebKit helpers are sampled. No user profile, desktop app, or PTY.
const { webkit } = require('@playwright/test')
const { writeFileSync } = require('node:fs')
const { dirname } = require('node:path')
const assert = require('node:assert/strict')
const { meter, total } = require('./processes.cjs')
const { setTimeout: pause } = require('node:timers/promises')
const { viewportReport } = require('./viewport-report.cjs')

async function run(metrics, launcher, code, options, withDeadline) {
  const server = await webkit.launchServer({
    executablePath: launcher, headless: true, host: '127.0.0.1',
    env: { ...process.env, METER: metrics.binary, WK_DIR: dirname(webkit.executablePath()) },
  })
  const samples = []
  try {
    const browser = await webkit.connect(server.wsEndpoint())
    const page = await browser.newPage()
    let pageError
    page.on('pageerror', error => { pageError ??= error })
    await page.addStyleTag({ path: require.resolve('@xterm/xterm/css/xterm.css') })
    await page.addScriptTag({ content: code })
    let identity
    await page.exposeFunction('sampleViewport', point => {
      const rows = metrics.snapshot(server.process().pid, options.mode, point.phase)
      const by = role => rows.filter(row => row.role === role)
      const key = by('web').map(row => row.pid + '/' + row.start).sort().join()
      identity ??= key
      assert.equal(key, identity, 'WebContent replaced')
      const sample = {
        ...point, at: Math.round(performance.now()), total: total(rows, 'footprint'),
        host: rows[0].footprint, web: total(by('web'), 'footprint'),
        gpu: total(by('gpu'), 'footprint'), net: total(by('net'), 'footprint'),
        hostCPU: Math.round(rows[0].cpu), webCPU: Math.round(total(by('web'), 'cpu')),
        fds: rows[0].fds, processes: rows.length,
      }
      samples.push(sample)
      console.log(options.mode, JSON.stringify(sample))
    })
    // Node owns the deadline so a stalled WebKit event loop cannot hang the run.
    const timeout = 45000 + 2 * options.rounds * options.interval + 2500 * options.idleSeconds
    async function measure() {
      const result = await page.evaluate(opts => window.viewportTest.profile(opts), options)
      const sample = phase => page.evaluate(name => window.viewportTest.afterClose(name), phase)
      await pause(750)
      await sample('closed')
      for (let s = 5; s < options.idleSeconds; s += 5) {
        await pause(5000)
        await sample('closed-' + s)
      }
      await pause(5000)
      await sample('settled')
      // Diagnostic only. Never let a GC request influence the natural samples.
      if (options.idleSeconds) {
        await page.requestGC()
        await pause(1000)
        await sample('gc')
      }
      return result
    }
    const result = await withDeadline(measure, timeout)
    if (pageError) throw pageError
    const { summary, alerts } = viewportReport(samples, options)
    console.log('RESULT', JSON.stringify({ ...summary, ...result, webkit: browser.version(), alerts }))
    return alerts
  } finally {
    await server.close()
  }
}

module.exports = async (code, withDeadline) => {
  assert.equal(process.platform, 'darwin')
  const modes = process.argv.slice(2).filter(arg => arg !== '--profile')
  const rounds = Number(process.env.TITORA_RENDER_ROUNDS || 80)
  const interval = Number(process.env.TITORA_RENDER_INTERVAL_MS || 350)
  const idleSeconds = Number(process.env.TITORA_RENDER_IDLE_SECONDS || 0)
  if (!modes.length) {
    if (idleSeconds) modes.push('parser', 'retain', 'release', 'switch')
    else modes.push('retain', 'release')
  }
  assert.ok(Number.isInteger(idleSeconds) && idleSeconds >= 0 && idleSeconds <= 600 && idleSeconds % 5 === 0)
  assert.ok(modes.every(mode => ['retain', 'release', 'switch', 'parser'].includes(mode)))
  assert.ok(Number.isInteger(rounds) && rounds >= 15 && rounds <= 5000)
  assert.ok(Number.isInteger(interval) && interval >= 300 && interval <= 10000)
  const metrics = meter()
  // pw_run.sh normally leaves a shell as the tracked PID. Use the same
  // bundled frameworks, but exec the browser as the responsibility owner.
  const launcher = metrics.binary + '-webkit'
  writeFileSync(launcher, `#!/bin/sh
export DYLD_FRAMEWORK_PATH="$WK_DIR" DYLD_LIBRARY_PATH="$WK_DIR"
exec "$METER" launch "$WK_DIR/Playwright.app/Contents/MacOS/Playwright" "$@"
`, { mode: 0o700 })
  const alerts = []
  for (const mode of modes) {
    const options = { mode, rounds, interval, idleSeconds }
    alerts.push(...await run(metrics, launcher, code, options, withDeadline))
  }
  assert.ok(!alerts.length, 'Resource growth in ' + alerts.join(', '))
}
