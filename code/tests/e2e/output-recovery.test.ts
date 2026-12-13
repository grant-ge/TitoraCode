import { test, expect, _electron as electron } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

test('a live shell survives fast output, opening history and reloading the workspace', async () => {
  test.skip(process.platform === 'win32', 'Uses a POSIX shell command')
  const directory = await mkdtemp(join(tmpdir(), 'titora-output-'))
  const app = await electron.launch({
    args: [`--user-data-dir=${directory}`, '.'],
    env: { ...process.env, INKESS_MOCK_MODE: 'true' },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-setup-phase="ready"]')).toBeVisible()
    await app.evaluate(({ BrowserWindow }, cwd) => {
      BrowserWindow.getAllWindows()[0].webContents.send('app:openFolder', cwd)
    }, directory)
    await expect(page.getByTestId('terminal-tab')).toHaveCount(1)
    const [shell] = await page.evaluate(() => window.api.pty.sessions())
    const screen = page.locator('.xterm-rows').first()
    await expect(screen).toBeVisible()
    await page.keyboard.press('Meta+Shift+h')
    // Send Escape to the history view, never to Bash's readline while the
    // workspace is still switching views.
    const search = page.getByPlaceholder(/Search history|搜索历史/)
    await expect(search).toBeVisible()
    await search.focus()
    await expect(search).toBeFocused()
    await page.evaluate(id => {
      window.api.pty.write(id, "awk 'BEGIN {for(i=0;i<40000;i++) print i; print 7319*29}'\r")
    }, shell.id)
    await page.keyboard.press('Escape')
    await expect(search).toBeHidden()
    await expect(screen).toBeVisible()
    await expect(screen).toContainText(String(7319 * 29), { timeout: 20_000 })
    await page.reload()
    await expect(page.getByTestId('terminal-tab')).toHaveCount(1)
    expect(await page.evaluate(() => window.api.pty.sessions())).toEqual([shell])
    await expect(screen).toContainText(String(7319 * 29))
    await page.evaluate(id => window.api.pty.write(id, "echo $((7320*29))\r"), shell.id)
    await expect(screen).toContainText(String(7320 * 29))
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})
