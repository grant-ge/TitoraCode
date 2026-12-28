// Exercise the production renderer with isolated, local IPC data. No real PTYs,
// credentials, subscription URLs or desktop preferences are read or written.
process.env.PLAYWRIGHT_BROWSERS_PATH ??= '0'
const { webkit, chromium, expect } = require('@playwright/test')
const { resolve } = require('node:path')
const assert = require('node:assert/strict')
const errors = []
async function workspace(browser, compact, linux = false) {
  const p = await browser.newPage({
    viewport: compact ? { width: 720, height: 480 } : { width: 1180, height: 780 },
    locale: compact ? 'en-US' : 'zh-CN',
  })
  p.setDefaultTimeout(4000)
  p.on('pageerror', (e) => errors.push(e.message))
  await p.route('**/*', (r) => {
    const url = new URL(r.request().url())
    if (url.origin !== 'http://localhost') return r.abort()
    const path = url.pathname
    return r.fulfill({
      path: resolve(__dirname, '../../dist/tauri', path === '/' ? 'index.html' : path.slice(1)),
    })
  })
  await p.addInitScript(([small, linux]) => {
    localStorage.setItem(
      'titora-settings',
      JSON.stringify({ theme: small ? 'dark' : 'light', language: small ? 'en' : 'zh' })
    )
    const nodes = ['东京 · 01', '新加坡 · 02', '香港 · 03', '洛杉矶 · 04', '法兰克福 · 05', '首尔 · 06']
    const choice = { id: 'catalog', nodes: linux && small ? 'Very long node '.repeat(8) : nodes[0] }
    const items = ['工作线路', '备用线路'].map((name, i) => ({ name, key: { id: String(i), revision: '1' } }))
    const profiles = { items, selected: '0' }
    const cwd = '/Projects/studio'
    const session = {
      id: 'shell',
      cwd,
      region: 'auto',
      environmentKey: 'system',
      timeZone: 'Asia/Shanghai',
    }
    const chats = []
    let custom = false

    const hist = { id: '1', cwd, title: 'studio', size: 2400, createdAt: Date.now(), closedAt: Date.now() }
    window.calls = []
    let service = 'unregistered'
    let seq = 1
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} }
    window.__TAURI_INTERNALS__ = {
      transformCallback() {
        return seq++
      },
      unregisterCallback() {},
      api: {},
      async invoke(cmd, args = {}) {
        window.calls.push(cmd)
        if (cmd === 'cli_choose') {
          custom = !args.reset
          return true
        }
        if (cmd === 'pty_create') window.created = args
        const toolPath = custom && args.engine === 'codex' ? '/home/dev/.nvm/versions/node/v22.0.0/bin/codex' : '/usr/local/bin/' + args.engine
        if (cmd === 'network_service') {
          if (args.action === 'register') service = 'pending'
          if (args.action === 'settings') service = 'ready'
          if (args.action === 'unregister') service = 'unregistered'
          return service
        }
        if (cmd === 'pty_attach') {
          const fn = args.output.onmessage
          fn?.(
            'studio % git status\r\nOn branch main\r\nnothing to commit, working tree clean\r\n\r\nstudio % '
          )
        }
        if (cmd === 'chat_create') {
          const meta = {
            id: 'test',
            title: '工作区布局审查',
            cwd,
            engine: args.engine,
            createdAt: Date.now(),
            updatedAt: Date.now(),
            messageCount: 0,
          }
          chats.push(meta)
          return meta
        }
        if (cmd === 'session_page') return new ArrayBuffer(0)
        return (
          {
            host_info: {
              mihomo: true,
              platform: linux ? 'linux' : 'darwin',
              cliVersions: !linux,
              appUpdates: true,
              homedir: '/Projects',
              tunnelCapable: linux,
              interrupted: false,
            },
            pty_sessions: [linux ? { ...session, engine: 'codex', environmentKey: 'proxy:cn' } : session],
            network_state: {
              profiles,
              hasProfile: true,
              choice,
              phase: 'on',
              enabled: true,
              error: '',
              regional: linux ? { source: 'zone', timeZone: 'Asia/Tokyo' } : { source: 'system' },
              version: 1,
              appProxy: {
                key: 'system', actualIp: '198.51.100.1', latencyMs: small ? 1234 : 81, mode: 'rules',
                tunnel: { phase: linux ? 'on' : 'off', system: linux, error: '' },
              },
            },
            network_access: {
              policy: { mode: 'rules', extras: false, fixed: false, port: 17897, rules: '' },
              revision: 'fixture', addresses: [],
            },
            network_profiles: profiles,
            network_profile: {
              ...items[Number(args.id ?? 0)],
              proxyUrl: 'https://example.org/list',
              tunnelUrl: '',
              region: 'auto',
              exitIp: '',
              choice,
            },
            network_catalog: { id: 'catalog', nodes, relay: [] },
            network_measure: nodes.map((name, i) => ({ name, delay: 36 + 17 * i })),
            desktop_login: 'off',
            app_release: { channel: 'stable', current: '1.0.0', cached: [], catalog: null },
            cli_info: { engine: args.engine, installed: true, version: args.engine === 'codex' ? 'codex-cli 0.180.0' : '2.1.222 (Claude Code)',
              path: toolPath, configured: custom && args.engine === 'codex' ? toolPath : null, source: custom && args.engine === 'codex' ? 'custom' : 'auto' },
            cli_diagnose: { version: 'codex-cli 0.180.0', path: toolPath, networkVersion: 1, loggedIn: true, proxied: true, timeZone: 'Asia/Tokyo' },
            cli_versions: {
              current: '1.2.3',
              previous: '1.1.0',
              installed: ['1.2.3', '1.1.0'],
              system: '1.0.0',
              systemVersion: '1.0.0',
            },
            git_branch: 'main',
            directory_page: {
              more: false,
              entries: ['src', 'docs', 'README.md', 'package.json'].map((name, i) => ({
                name,
                path: cwd + '/' + name,
                isDirectory: i < 2,
              })),
            },
            read_preview: { kind: 'text', text: '# Studio\n\nExample documentation.\n', next: null },
            session_list: [hist],
            chat_list: [...chats],
            chat_history: { events: [], before: null, skipped: false },
            pty_cwd: cwd,
            pty_create: { ...session, id: 'third' },
            select_directory: cwd,
          }[cmd] ?? null
        )
      },
    }
  }, [compact, linux])
  await p.goto('http://localhost/')
  await p.waitForSelector('.xterm-screen')
  return p
}
async function check(browser, compact) {
  const page = await workspace(browser, compact)
  const id = (name) => page.getByTestId(name)
  const press = (key) => page.keyboard.press(key)
  const effects = () =>
    page.evaluate(() =>
      window.calls.filter((cmd) =>
        ['pty_write', 'pty_kill', 'session_delete', 'network_enable'].includes(cmd)
      )
    )
  await page.locator('[data-testid=sidebar-project] .project-expand').click()
  await page.getByText('README.md', { exact: true }).first().click()
  await expect(page.locator('.file-preview')).toBeVisible()
  await id('open-settings').click()
  await expect(page.locator('dialog :focus')).toHaveCount(1)
  await page.locator('.node-tools button').first().click()
  await expect(page.locator('.node-summary')).toBeVisible()
  const geometry = await page.evaluate(() => {
    const rect = (el) => el.getBoundingClientRect()
    const fields = rect(document.querySelector('.network-fields'))
    const visible = [...document.querySelectorAll('.node-row')].filter((el) => {
      const { top, bottom } = rect(el)
      return top >= fields.top && bottom <= Math.min(fields.bottom, rect(el.parentElement).bottom)
    })
    const controls = [
      ...document.querySelectorAll('.profile-tools, .subscription-entry, .node-picker .node-tools'),
    ].map((row) => [...row.children].map((el) => [rect(el).height, rect(el).top - rect(row).top]))
    return { visible: visible.length, controls }
  })
  assert.equal(geometry.visible, 4)
  assert.equal(geometry.controls.length, 3)
  for (const row of geometry.controls) for (const control of row) assert.deepEqual(control, [34, 0])
  const nodes = page.locator('.node-row')
  await nodes.nth(1).click()
  await expect(id('profile-enable')).toBeEnabled()
  await expect(page.locator('.pending-node')).toContainText('新加坡')
  await nodes.first().click()
  await expect(id('profile-enable')).toBeDisabled()
  await page.locator('.profile-tools button[aria-expanded]').click()
  await id('profile-name').fill('Draft')
  await press('Shift+Tab')
  await press('Tab')
  await expect(page.locator('dialog :focus')).toHaveCount(1)
  await id('settings-policy').click()
  const policy = page.locator('.proxy-settings')
  await expect(policy.locator('textarea')).toBeVisible()
  for (const index of [0, 1, 2]) {
    await id(['settings-policy', 'network-ports', 'network-mac'][index]).click()
    assert(await policy.evaluate(el => [el, ...el.querySelectorAll('.policy-body, .policy-footer')].every(v => v.scrollWidth <= v.clientWidth + 1)))
    if (index === 1) {
      const input = policy.locator('input')
      await expect(input).toBeDisabled()
      await policy.getByRole('switch').click()
      await expect(input).toHaveValue('17897')
      await input.fill('7897')
      await expect(policy.locator('.policy-footer .primary')).toBeEnabled()
      await policy.locator('.policy-footer button').first().click()
      await expect(input).toBeDisabled()
    }
    if (index === 2) {
      await id('service-register').click()
      await expect(policy.locator('[data-service=pending]')).toBeVisible()
      await id('service-settings').click()
      await expect(policy.locator('[data-service=ready]')).toBeVisible()
      await id('service-unregister').click()
      await policy.locator('.policy-tools button').last().click()
      await expect(policy.locator('[data-service=unregistered]')).toBeVisible()
    }
    if (process.env.TITORA_POLICY_SNAPSHOTS) await page.locator('.settings-panel').screenshot({
      path: resolve(process.env.TITORA_POLICY_SNAPSHOTS, (compact ? 'en' : 'zh') + index + '.png'),
    })
  }
  await id('settings-cli').click()
  await expect(page.locator('.cli-target select').first()).toBeVisible()
  await id('settings-appearance').click()
  const radios = page.locator('input[name=theme]')
  await radios.first().focus()
  await press('ArrowDown')
  await expect(radios.nth(1)).toBeChecked()
  await press('Meta+w')
  await expect(page.locator('dialog[open]')).toHaveCount(2)
  await press('Escape')
  await expect(id('profile-name')).toHaveValue('Draft')
  await press('Escape')
  await id('confirm-action').click()
  await expect(page.locator('dialog[open]')).toHaveCount(0)
  await expect(page.locator('.file-preview')).toBeVisible()
  await press('Escape')
  await id('show-history').click()
  await page.locator('.history-remove').click()
  await expect(id('confirm-action')).toBeVisible()
  await press('Escape')
  await expect(page.locator('.history-list')).toBeVisible()
  await page.locator('[data-session-id]').first().click()
  await expect(page.locator('.history-detail')).toBeVisible()
  if (compact) {
    await expect(page.locator('.history-list')).toBeHidden()
    await page.locator('.history-back').click()
    await expect(page.locator('.history-list')).toBeVisible()
  }
  await press('Escape')
  await press('Meta+k')
  await expect(page.locator('.command-dialog input')).toBeFocused()
  await press('Enter')
  await expect(page.locator('.command-dialog')).toHaveCount(0)
  await page.waitForFunction(() => window.calls.includes('pty_create'))
  await id('toggle-chat').click()
  await page.locator('.chat-empty button').first().click()
  const draft = page.locator('.chat-drawer textarea')
  await expect(draft).toBeFocused()
  await draft.fill('keep me')
  await id('close-chat').click()
  await id('toggle-chat').click()
  await expect(draft).toHaveValue('keep me')
  for (const action of [
    'network-indicator',
    'open-browser',
    'launch-claude',
    'launch-codex',
    'cli-login',
    'show-history',
  ])
    await id(action).click({ trial: true })
  await press('Meta+w')
  await expect(page.locator('.chat-drawer')).toHaveCount(0)
  assert.deepEqual(await effects(), [])
  await id('show-history').click()
  await page.locator('.history-remove').click()
  await id('confirm-action').click()
  await expect(page.locator('.history-remove')).toHaveCount(0)
  assert.deepEqual(await effects(), ['session_delete'])
  await page.close()
}
async function toolbar(browser, compact) {
  const page = await workspace(browser, compact, true)
  const id = name => page.getByTestId(name)
  const latency = id('network-latency')
  await expect(latency).toHaveText(compact ? '1234 ms' : '81 ms')
  const checkBounds = async () => {
    assert(await latency.evaluate(el => {
      const bounds = s => document.querySelector(s).getBoundingClientRect()
      const ms = el.getBoundingClientRect()
      const network = bounds('[data-testid="network-indicator"]')
      const browser = bounds('[data-testid="open-browser"]')
      return ms.width > 0 && ms.left >= network.left && ms.right <= network.right && network.right <= browser.left &&
        browser.right <= innerWidth && ms.bottom <= bounds('.titlebar-drag').bottom && el.scrollWidth <= el.clientWidth + 1
    }))
  }
  await checkBounds()
  await id('network-indicator').click()
  await expect(id('scope-system')).toHaveAttribute('aria-pressed', 'true')
  if (process.env.TITORA_NETWORK_SNAPSHOTS) await page.screenshot({
    path: resolve(process.env.TITORA_NETWORK_SNAPSHOTS, compact ? 'compact.png' : 'network.png'),
  })
  await id('mode-global').click()
  await id('scope-tun').click()
  await expect(id('active-routing')).toHaveAttribute('data-mode', 'rules')
  await expect(id('apply-route')).toBeInViewport()
  await checkBounds()
  await page.keyboard.press('Escape')
  await expect(page.locator('.network-panel')).toHaveCount(0)
  await page.mouse.move(2, 2)
  await page.keyboard.press('Control+k')
  await page.locator('.command-dialog input').fill(compact ? 'Switch node' : '切换节点')
  await expect(page.locator('.command-dialog span').filter({ hasText: compact ? 'Switch node' : '切换节点' })).toHaveCount(1)
  await page.locator('.command-dialog input').press('Enter')
  await expect(page.locator('.network-panel .node-list')).toBeVisible()
  await page.keyboard.press('Escape')
  assert(await page.evaluate(() => !window.calls.some(cmd => ['network_tunnel','network_action','network_policy'].includes(cmd))))
  await id('open-browser').click()
  await page.waitForFunction(() => window.calls.includes('browser_open'))
  await id('open-settings').click()
  await id('settings-cli').click()
  await expect(page.locator('.cli-target select')).toHaveCount(0)
  await id('choose-codex').click()
  await expect(id('versions-codex')).toContainText('.nvm/')
  await id('check-codex').click()
  await expect(id('report-codex')).toContainText('Asia/Tokyo')
  assert(await page.locator('.settings-scroll:not([hidden])').last().evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  if (process.env.TITORA_TOOLS_SNAPSHOTS) await page.locator('.settings-panel').screenshot({
    path: resolve(process.env.TITORA_TOOLS_SNAPSHOTS, compact ? 'tools-en.png' : 'tools-zh.png'),
  })
  await page.getByRole('button', { name: compact ? 'Use automatic' : '恢复自动查找' }).click()
  await expect(id('versions-codex')).toContainText('/usr/local/bin/codex')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: compact ? 'Resume from history' : '选择历史会话' }).click()
  await page.waitForFunction(() => window.created?.resume)
  assert.deepEqual(await page.evaluate(() => window.created), { cwd: '/Projects/studio', engine: 'codex', resume: true })
  assert(await page.evaluate(() => !window.calls.includes('pty_kill')))
  await page.close()
}
async function main() {
  for (const engine of ['webkit', 'chrome']) {
    const browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' })
    try {
      for (const compact of [false, true]) {
        await toolbar(browser, compact)
        await check(browser, compact)
      }
      assert.deepEqual(errors, [])
      console.log('PASS', engine, 'workspace layout, modal focus, shortcuts, confirmations and drafts')
    } finally {
      await browser.close()
    }
  }
}
main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
