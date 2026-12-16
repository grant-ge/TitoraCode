// Use Playwright's project-local browser cache; never use a personal profile.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0'
const { chromium, webkit } = require('@playwright/test')
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const { setTimeout: pause } = require('node:timers/promises')

async function withDeadline(operation, ms) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('Viewport test timed out')), ms)
  })
  try {
    return await Promise.race([operation(), timeout])
  } finally {
    clearTimeout(timer)
  }
}

async function main() {
  const { build } = await import('vite')
  const bundle = await build({
    configFile: false,
    logLevel: 'error',
    build: {
      write: false,
      lib: { entry: resolve(__dirname, 'viewport.js'), name: 'viewportTest', formats: ['iife'] },
    },
  })
  const script = [bundle].flat().flatMap(result => result.output).find(chunk => chunk.isEntry)
  if (process.argv.includes('--profile')) return require('./viewport-profile.cjs')(script.code, withDeadline)
  const engines = process.argv.includes('--both') ? ['chrome', 'webkit'] : [process.env.TITORA_TEST_BROWSER || 'chrome']
  for (const engine of engines) await exercise(engine, script.code)
}

async function exercise(engine, code) {
  const browser = engine === 'webkit'
    ? await webkit.launch({ headless: true })
    : await chromium.launch({ channel: engine, headless: true })
  try {
    const page = await browser.newPage()
    let pageError
    page.on('pageerror', error => { pageError ??= error })
    await page.addStyleTag({ path: require.resolve('@xterm/xterm/css/xterm.css') })
    await page.addScriptTag({ content: code })
    const result = await withDeadline(() => page.evaluate(() => window.viewportTest.exercise()), 15000)
    if (process.argv.includes('--lifecycle')) {
      await withDeadline(() => page.evaluate(() => window.viewportTest.lifecycle()), 30000)
      const probe = async closeLast => {
        await pause(500)
        return withDeadline(async () => {
          await page.requestGC()
          return page.evaluate(close => window.viewportTest.survivors(close), closeLast)
        }, 10000)
      }
      console.log(engine, 'One open', await probe(true))
      // Reading WeakRefs keeps the targets alive for the current JS job.
      // Give WebKit a collection cycle between jobs without dereferencing
      // the survivors. Still require every tracked object to disappear.
      let remaining = await probe(false)
      if (Object.values(remaining).some(Boolean)) {
        console.log(engine, 'Awaiting collection', remaining)
        await withDeadline(async () => {
          await page.requestGC()
          await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
        }, 5000)
        remaining = await probe(false)
      }
      console.log(engine, 'All closed', remaining)
      assert.deepEqual(remaining, { term: 0, host: 0, root: 0, row: 0, cell: 0, search: 0 }, 'Lifecycle probe inconclusive')
    }
    if (process.argv.includes('--cycles')) await switchCycles(page, engine)
    if (pageError) throw pageError
    console.log(engine, browser.version(), result)
    console.log('PASS eight parsers, deferred display, OSC, alternate screen, search, selection, row recovery and resize')
  } finally {
    await browser.close()
  }
}

async function switchCycles(page, engine) {
  const rounds = Number(process.env.TITORA_RENDER_ROUNDS || 860)
  assert.ok(Number.isInteger(rounds) && rounds >= 15 && rounds <= 5000)
  const unresolved = []
  for (let cycle = 1; cycle <= 3; cycle++) {
    await withDeadline(() => page.evaluate(n => window.viewportTest.switchCycle(n), rounds), 30000 + 200 * rounds)
    for (const stage of ['natural', 'gc1', 'gc2']) {
      await pause(1000)
      if (stage !== 'natural') {
        await withDeadline(() => page.requestGC(), 10000)
        await pause(1000)
      }
      const indexes = await withDeadline(() => page.evaluate(() => window.viewportTest.cycleSurvivors()), 10000)
      console.log(engine, cycle, stage, JSON.stringify(indexes))
      if (stage === 'gc2' && indexes.flat().length) unresolved.push(cycle)
    }
  }
  // Preserve later observations even if an earlier probe found survivors.
  assert.deepEqual(unresolved, [], 'Switch cycle probe inconclusive')
}

main().catch(error => { console.error(error); process.exitCode = 1 })
