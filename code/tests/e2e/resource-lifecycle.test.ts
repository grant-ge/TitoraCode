import { test, expect, _electron as electron } from '@playwright/test'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, rm, access } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('workspace, terminals, browser and network return to baseline', async () => {
  test.skip(process.platform !== 'darwin', 'Tests macOS activation and POSIX signals')
  const duration = Number(process.env.TITORA_SOAK_SECONDS || 0) * 1000
  test.setTimeout(duration + 180000)
  const dir = await mkdtemp(join(tmpdir(), 'titora-soak-'))
  const server = createServer((_, res) => res.end('<title>Local lifecycle probe</title>'))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test port')
  const app = await electron.launch({
    args: [`--user-data-dir=${dir}`, '.'],
    env: { ...process.env, INKESS_MOCK_MODE: 'true' },
  })
  try {
    let page = await app.firstWindow()
    const ready = () => page.locator('[data-setup-phase="ready"]').waitFor()
    await ready()
    const snapshot = () => page.evaluate(() => window.api.diagnostics.resources())
    const baseline = await snapshot()
    const clean = async () => expect.poll(snapshot, { timeout: 6000 }).toMatchObject({
      processes: 0, channels: 0, chats: 0, stats: 0, recordings: 0, browsers: 0, pages: baseline.pages,
    })
    const deadline = Date.now() + duration
    let round = 0
    do {
      for (let i = 0; i < 50; i++) {
        await page.evaluate(async cwd => {
          const { id, error } = await window.api.pty.create({ cwd })
          if (!id) throw new Error(error ?? 'create failed')
          window.api.pty.kill(id)
        }, dir)
        if (i % 5 === 4) await clean()
      }
      for (let i = 0; i < 20; i++) {
        const result = await page.evaluate(url => window.api.browser.open(url), `http://127.0.0.1:${address.port}/`)
        expect(result.success).toBe(true)
        await expect.poll(async () => (await snapshot()).pages).toBeGreaterThan(baseline.pages)
        if (i % 2) await page.evaluate(() => window.api.browser.closeAll())
        else await app.evaluate(({ BaseWindow, BrowserWindow }) => {
          const workspace = BrowserWindow.getAllWindows()[0]
          const browser = BaseWindow.getAllWindows().find(w => w.id !== workspace.id)
          if (!browser) throw new Error('No browser to close')
          browser.close()
        })
        await clean()
        const status = await page.evaluate(async () => {
          const on = await window.api.network.enable({ region: 'jp', proxyUrl: 'socks5://127.0.0.1:1080',
            exitIp: '', tunnelUrl: '', useHelper: true })
          const off = await window.api.tun.stop()
          return on.success && off.success
        })
        expect(status).toBe(true)
      }
      const current = await snapshot()
      console.log('Resource round', ++round, current)
      // Electron may open additional sockets, but leaked per-PTY descriptors accumulate.
      expect(current.descriptors!).toBeLessThan(baseline.descriptors! + 40)
    } while (Date.now() < deadline)

    await page.evaluate(async cwd => {
      const { id } = await window.api.pty.create({ cwd })
      if (!id) throw new Error('create failed')
      window.api.pty.write(id, "trap '' HUP TERM; sleep 1; awk 'BEGIN {for(i=0;i<200000;i++) print i}'; touch done\r")
    }, dir)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await expect.poll(() => access(join(dir, 'done')).then(() => true, () => false), { timeout: 10000 }).toBe(true)
    await access(join(dir, 'browser.sock'))
    const next = app.waitForEvent('window')
    await app.evaluate(({ app }) => app.emit('activate'))
    page = await next
    await ready()
    await page.evaluate(() => window.api.pty.killAll())
    await clean()
  } finally {
    server.close()
    const start = Date.now()
    await app.close()
    console.log('Quit ms', Date.now() - start)
    await rm(dir, { recursive: true, force: true })
  }
})

test('sample terminal selection and echo latency on macOS', async () => {
  test.setTimeout(60000)
  test.skip(process.platform !== 'darwin')
  const dir = await mkdtemp(join(tmpdir(), 'titora-sample-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${dir}`, '.'],
    env: { ...process.env, INKESS_MOCK_MODE: 'true' },
  })
  try {
    const page = await app.firstWindow()
    await page.locator('[data-setup-phase="ready"]').waitFor()
    for (let n = 1; n <= 2; n++) {
      const cwd = join(dir, String(n))
      await mkdir(cwd)
      await app.evaluate(({ BrowserWindow }, folder) => BrowserWindow.getAllWindows()[0].webContents.send('app:openFolder', folder), cwd)
      await expect(page.getByTestId('terminal-tab')).toHaveCount(n)
    }
    await expect(page.locator('.xterm-rows')).toHaveCount(2)
    const timings = await page.evaluate(async () => {
      const tabs = document.querySelectorAll<HTMLElement>('[data-testid=terminal-tab]')
      const sessions = await window.api.pty.sessions()
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const selected: number[] = [], echo: number[] = []
      for (let i = 0; i < 32; i++) {
        const k = i % 2
        const start = performance.now()
        tabs[k].click()
        do {
          await frame()
          if (performance.now() - start > 2000) throw new Error('tab selection timeout')
        } while (tabs[k].getAttribute('aria-current') !== 'true')
        const write = performance.now()
        const rows = Array.from(document.querySelectorAll<HTMLElement>('.xterm-rows')).find(el => el.offsetHeight)
        window.api.pty.write(sessions[k].id, 'echo $((2345678+' + i + '))\r')
        while (!rows?.textContent?.includes(String(2345678 + i))) {
          if (performance.now() - write > 2500) throw new Error('echo timeout')
          await frame()
        }
        if (i >= 2) {
          selected.push(write - start)
          echo.push(performance.now() - write)
        }
      }
      const p95 = (arr: number[]) => arr.sort((a, b) => a - b)[Math.ceil(arr.length * 0.95) - 1]
      return { selectionP95: p95(selected), shellEchoP95: p95(echo) }
    })
    console.log('Terminal ms', timings)
    const cpu = () => app.evaluate(({ app }) => app.getAppMetrics().reduce((sum, p) => sum + p.cpu.percentCPUUsage, 0))
    await page.waitForTimeout(6000)
    await cpu()
    const samples = []
    for (let i = 0; i < 3; i++) {
      await page.waitForTimeout(3000)
      samples.push(await cpu())
    }
    console.log('Idle CPU percent (Electron)', samples)
  } finally {
    await app.close()
    await rm(dir, { recursive: true, force: true })
  }
})
