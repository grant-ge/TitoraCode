import { createServer } from 'node:http'
import { test, expect, _electron as electron } from '@playwright/test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('switching network preserves the original shell and offers a fresh terminal', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'inkess-network-test-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${directory}`, '.'],
    env: { ...process.env, INKESS_MOCK_MODE: 'true' },
  })
  try {
    const page = await app.firstWindow()
    const settings = page.locator('[title="Settings"]')
    await expect(settings).toBeVisible()
    expect(await page.evaluate(() => window.api.network.state())).toMatchObject({ phase: 'off', version: 0 })
    await app.evaluate(({ BrowserWindow }, cwd) => {
      BrowserWindow.getAllWindows()[0].webContents.send('app:openFolder', cwd)
    }, directory)
    const tabs = page.getByTestId('terminal-tab')
    await expect(tabs).toHaveCount(1)
    await settings.click()
    await page.getByPlaceholder('socks5://host:port').fill('socks5://127.0.0.1:1080')
    await page.getByRole('combobox').selectOption('jp')
    await page.getByRole('button', { name: /Enable network|开启网络增强/ }).click()
    await expect.poll(() => page.evaluate(() => window.api.network.state())).toMatchObject({ phase: 'on', region: 'jp' })
    await page.keyboard.press('Escape')
    await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused()
    const old = page.getByRole('button', { name: /Previous environment|旧环境/ })
    await expect(old).toHaveCount(1)
    await page.getByRole('button', { name: /Keep using|继续使用/ }).click()
    await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused()
    await page.keyboard.type('first_character')
    await expect(page.locator('.xterm-rows').first()).toContainText('first_character')
    await old.click()
    await page.getByRole('button', { name: /New terminal here|在同一目录新建终端/ }).click()
    await expect(tabs).toHaveCount(2)
    await expect(old).toHaveCount(1)
    await settings.click()
    await page.getByRole('button', { name: /Use system network|使用系统网络/ }).click()
    await expect.poll(() => page.evaluate(() => window.api.network.state())).toMatchObject({ phase: 'off', version: 2 })
    await page.keyboard.press('Escape')
    await expect(tabs).toHaveCount(2)
    await expect(old).toHaveCount(1)
    await expect(tabs.first().getByRole('button', { name: /Previous environment|旧环境/ })).toHaveCount(0)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('close buttons work for a background terminal and the last terminal', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'titoracode-close-test-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${directory}`, '.'],
    env: { ...process.env, INKESS_MOCK_MODE: 'true' },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-setup-phase="ready"]')).toBeVisible()
    const tabs = page.getByTestId('terminal-tab')
    const closeButton = (name: string) => tabs.filter({ hasText: name })
      .getByRole('button', { name: /Close Tab|关闭标签页/i })
    for (const name of ['first-project', 'second-project']) {
      const path = join(directory, name)
      await mkdir(path)
      await app.evaluate(({ BrowserWindow }, cwd) => {
        BrowserWindow.getAllWindows()[0].webContents.send('app:openFolder', cwd)
      }, path)
      await expect(closeButton(name)).toBeVisible()
    }
    await expect(closeButton('first-project')).toHaveCSS('opacity', '1')
    await closeButton('first-project').click()
    const first = tabs.filter({ hasText: 'first-project' })
    const prompt = first.getByRole('status')
    await expect(prompt).toBeInViewport()
    await expect(tabs).toHaveCount(2)
    await first.getByRole('button', { name: await prompt.innerText() }).click()
    await expect(first).toHaveCount(0)
    await expect(tabs).toHaveCount(1)
    await closeButton('second-project').focus()
    await page.keyboard.press('Enter')
    await expect(tabs.getByRole('status')).toBeInViewport()
    await page.keyboard.press('Enter')
    await expect(tabs).toHaveCount(0)
    await expect(page.locator('[title="Settings"]')).toBeVisible()
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('a rejected or stalled subscription preserves the current route and shell IPC', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'titora-switch-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${directory}`, '.'],
    env: { ...process.env, INKESS_MOCK_MODE: 'true' },
  })
  let pending = false
  const server = createServer((req, res) => {
    if (req.url === '/wait') {
      pending = true
      return
    }
    res.writeHead(503).end()
  })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const addr = server.address()
    if (!addr || typeof addr === 'string') throw new Error('Test server unavailable')
    const origin = `http://127.0.0.1:${addr.port}`
    const page = await app.firstWindow()
    await expect(page.locator('[data-setup-phase="ready"]')).toBeVisible()
    const profile = { region: 'jp', proxyUrl: 'socks5://127.0.0.1:1080', exitIp: '', tunnelUrl: '', useHelper: true }
    expect(await page.evaluate(p => window.api.network.enable(p), profile)).toEqual({ success: true })
    const before = await page.evaluate(() => window.api.network.state())
    const failed = await page.evaluate(p => window.api.network.enable(p), { ...profile, proxyUrl: origin + '/fail' })
    expect(failed).toMatchObject({ success: false, error: 'HTTP 503' })
    expect(await page.evaluate(() => window.api.network.state())).toEqual(before)
    await page.locator('[title="Settings"]').click()
    const proxy = page.getByPlaceholder('socks5://host:port')
    await proxy.click()
    await proxy.fill(origin + '/wait')
    await page.locator('.network-actions .primary').click()
    await expect.poll(() => pending).toBe(true)
    expect(await page.evaluate(() => window.api.pty.sessions())).toEqual([])
    await page.getByRole('button', { name: /^Cancel$|^取消$/ }).click()
    await expect(page.locator('.network-status')).toHaveAttribute('data-phase', 'on', { timeout: 1500 })
    expect(await page.evaluate(() => window.api.network.state())).toEqual(before)
    expect(await page.evaluate(() => window.api.network.profile())).toEqual(profile)
    await page.getByRole('button', { name: /Use system network|使用系统网络/ }).click()
    await proxy.click()
    await proxy.fill('socks5://127.0.0.1:9999')
    await page.getByRole('button', { name: /Save profile|Save settings|保存配置/i }).click()
    await page.getByRole('button', { name: /Restore last route|恢复上次线路/ }).click()
    await expect(page.locator('.network-status')).toHaveAttribute('data-phase', 'on')
    expect(await page.evaluate(() => window.api.network.profile())).toEqual(profile)
  } finally {
    server.closeAllConnections()
    server.close()
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('project selection, history, reload, exit and overflow keep the intended shell accessible', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'titora-mru-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${directory}`, '.'],
    env: { ...process.env, INKESS_MOCK_MODE: 'true' },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-setup-phase="ready"]')).toBeVisible()
    const tabs = page.getByTestId('terminal-tab')
    const open = async (name: string) => {
      const cwd = join(directory, name)
      await mkdir(cwd, { recursive: true })
      const count = await tabs.count()
      await app.evaluate(({ BrowserWindow }, path) => {
        BrowserWindow.getAllWindows()[0].webContents.send('app:openFolder', path)
      }, cwd)
      await expect(tabs).toHaveCount(count + 1)
    }
    const atlas = page.getByTestId('sidebar-project').filter({ hasText: 'Atlas' })
    await open('Atlas')
    await open('Atlas')
    await open('Billing')
    await atlas.click()
    await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'true')
    await page.reload()
    await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'true')
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+h' : 'Control+Shift+h')
    await expect(page.locator('.xterm:visible')).toHaveCount(0)
    await tabs.first().click()
    await expect(page.locator('.xterm-helper-textarea').first()).toBeFocused()
    await page.keyboard.type('exit')
    await page.keyboard.press('Enter')
    await expect(tabs.first()).toContainText(/Exited|已退出/)
    await tabs.nth(2).click()
    await atlas.click()
    await expect(tabs.nth(1)).toHaveAttribute('aria-current', 'true')
    for (let i = 0; i < 5; i++) await open('AuthenticationService-' + i)
    await page.evaluate(() => window.api.network.enable({
      region: 'jp', proxyUrl: 'socks5://127.0.0.1:1080', exitIp: '', tunnelUrl: '', useHelper: true,
    }))
    for (const width of [1100, 800]) {
      await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0].setSize(width, 600), width)
      await expect(tabs.last()).toBeInViewport({ ratio: 0.98 })
      await expect(page.locator('[title="Settings"]')).toBeInViewport()
    }
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test('consented detection follows the shell exit, survives proxy switching and never changes a live shell', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'titora-detect-'))
  const shell = JSON.stringify({ ip: '203.0.113.42', country_code: 'JP', city: 'Tokyo', timezone: 'Asia/Tokyo' })
  const system = JSON.stringify({ ip: '192.0.2.14', country_code: 'SG', city: 'Singapore', timezone: 'Asia/Singapore' })
  const app = await electron.launch({
    args: [`--user-data-dir=${directory}`, '.'],
    env: { ...process.env, INKESS_MOCK_MODE: 'true', TZ: 'UTC',
      INKESS_MOCK_EXITS: JSON.stringify({ shell, system, ipv4: shell, alternate: 'ip=192.0.2.14\nloc=SG\n' }) },
  })
  try {
    const page = await app.firstWindow()
    const snapshot = () => page.evaluate(async () => (await window.api.network.state()).detection)
    await expect(page.locator('[data-setup-phase="ready"]')).toBeVisible()
    expect(await snapshot()).toMatchObject({ report: null, settings: { consent: 'ask' } })
    await page.getByRole('button', { name: /Enable detection|同意并开启检测/ }).click()
    await expect.poll(snapshot).toMatchObject({
      effective: { timeZone: 'Asia/Tokyo' }, report: { mismatch: true, shell: { maskedIp: '203.***.***.42' } },
    })
    await app.evaluate(({ BrowserWindow }, cwd) => {
      BrowserWindow.getAllWindows()[0].webContents.send('app:openFolder', cwd)
    }, directory)
    const tabs = page.getByTestId('terminal-tab')
    await expect(tabs).toHaveCount(1)
    const command = process.platform === 'win32' ? 'echo $env:TZ\r' : 'echo "$TZ"\r'
    await page.evaluate(async cmd => window.api.pty.write((await window.api.pty.sessions())[0].id, cmd), command)
    await expect(page.locator('.xterm-rows').first()).toContainText('Asia/Tokyo')
    await page.getByTestId('network-indicator').click()
    await expect(page.locator('.detection-summary')).toContainText('203.***.***.42')
    await page.getByRole('button', { name: /Network settings|网络设置/i }).click()
    await page.getByRole('button', { name: /IPv4.*IPv6/ }).click()
    await expect.poll(snapshot).toMatchObject({ report: { diagnostics: { different: true } } })
    const zone = page.locator('.zone-editor input')
    await zone.fill('America/Denver')
    await zone.press('Enter')
    await expect.poll(snapshot).toMatchObject({ effective: { timeZone: 'America/Denver' } })
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /New terminal here|在同一目录新建终端/ }).click()
    await expect(tabs).toHaveCount(2)
    expect(await page.evaluate(async () => (await window.api.pty.sessions()).map(item => item.timeZone)))
      .toEqual(['Asia/Tokyo', 'America/Denver'])
    await page.locator('[title="Settings"]').click()
    await page.getByRole('button', { name: /Proxy configuration|网络增强配置/ }).click()
    await page.getByPlaceholder('socks5://host:port').fill('socks5://127.0.0.1:1080')
    await page.getByRole('combobox').selectOption('sg')
    await page.getByRole('button', { name: /Enable network|开启网络增强/ }).click()
    await expect.poll(snapshot).toMatchObject({ report: null, effective: { timeZone: 'Asia/Singapore' } })
    await expect(page.getByRole('button', { name: /Turn off system exit detection|关闭系统出口检测/ })).toBeEnabled()
    await page.getByRole('button', { name: /Use system network|使用系统网络/ }).click()
    await expect.poll(snapshot).toMatchObject({ effective: { timeZone: 'America/Denver' }, report: { mismatch: true } })
    await page.reload()
    await page.locator('[title="Settings"]').click()
    await page.getByRole('button', { name: /Turn off detection|关闭检测并跟随系统/ }).click()
    await expect.poll(snapshot).toMatchObject({ effective: { timeZone: 'UTC' }, report: null, settings: { consent: 'disabled' } })
    await page.keyboard.press('Escape')
    await tabs.first().click()
    await page.evaluate(async cmd => window.api.pty.write((await window.api.pty.sessions())[0].id, cmd),
      process.platform === 'win32' ? 'echo LIVE-$env:TZ\r' : 'echo LIVE-$TZ\r')
    await expect(page.locator('.xterm-rows').first()).toContainText('LIVE-Asia/Tokyo')
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})
