import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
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
    const old = page.getByRole('button', { name: /Previous environment|旧环境/ })
    await expect(old).toHaveCount(1)
    await page.getByRole('button', { name: /Keep using|继续使用/ }).click()
    await old.click()
    await page.getByRole('button', { name: /New terminal here|在同一目录新建终端/ }).click()
    await expect(tabs).toHaveCount(2)
    await expect(old).toHaveCount(1)
    await settings.click()
    await page.getByRole('button', { name: /Use system network|使用系统网络/ }).click()
    await expect.poll(() => page.evaluate(() => window.api.network.state())).toMatchObject({ phase: 'off', version: 2 })
    await page.keyboard.press('Escape')
    await expect(tabs).toHaveCount(2)
    await expect(old).toHaveCount(2)
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})
