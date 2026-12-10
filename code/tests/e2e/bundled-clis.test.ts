import { _electron as electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('a fresh Mac workspace runs both bundled CLIs without installing tools', async () => {
  const bundle = process.env.TITORACODE_TEST_APP
  test.skip(!bundle, 'Requires a packaged Apple Silicon app')
  const directory = await mkdtemp(join(tmpdir(), 'titoracode-fresh-'))
  const app = await electron.launch({
    executablePath: join(bundle!, 'Contents/MacOS/TitoraCode'),
    args: [`--user-data-dir=${directory}`],
    env: { ...process.env, INKESS_MOCK_MODE: 'false' },
  })
  try {
    const page = await app.firstWindow()
    await expect(page.locator('[data-setup-phase="ready"]')).toBeVisible()
    const resources = await app.evaluate(() => process.resourcesPath)
    const userData = await app.evaluate(({ app }) => app.getPath('userData'))
    expect(await realpath(userData)).toBe(await realpath(directory))
    for (const engine of ['claude', 'codex'] as const) {
      const info = await page.evaluate(engine => window.api.cli.getInfo(engine), engine)
      expect(info.installed).toBe(true)
      expect(info.path.startsWith(join(resources, 'cli', engine) + '/')).toBe(true)
      expect(execFileSync(info.path, ['--version'], { encoding: 'utf8' })).toContain(info.version)
      expect(await readdir(join(directory, 'cli', engine))).toEqual([])
    }
    expect(await readdir(directory)).not.toContain('tools')
  } finally {
    await app.close()
    await rm(directory, { recursive: true, force: true })
  }
})
