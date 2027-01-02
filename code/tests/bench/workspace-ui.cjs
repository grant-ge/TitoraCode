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
  await p.addInitScript(workspaceFixture(), [compact, linux])
  await p.goto('http://localhost/')
  await p.waitForSelector('.xterm-screen')
  return p
}

function workspaceFixture() {
  return ([small, linux]) => {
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
    let managed = !linux

    const hist = { id: '1', cwd, title: 'studio', size: 2400, createdAt: Date.now(), closedAt: Date.now() }
    window.calls = []
    window.terminalWrites = []
    const instances = new Set()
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
        if (cmd === 'pty_write') window.terminalWrites.push(args.data)
        if (cmd === 'network_action' && args.action === 'test') {
          return new Promise(resolve => { window.finishCheck = () => resolve(null) })
        }
        if (cmd === 'browser_open') {
          window.lastBrowser = args
          if (args.profile) instances.add(args.profile.id)
          return
        }
        if (cmd === 'browser_instances') return [...instances]
        if (cmd === 'network_traffic') return { up: 126000, down: 3400000 }
        if (cmd === 'browser_default') {
          if (args.set) {
            return new Promise(resolve => {
              window.confirmBrowser = accepted => {
                window.defaultBrowser = accepted
                resolve(accepted)
              }
            })
          }
          return !!window.defaultBrowser
        }
        if (cmd === 'browser_stop_instance') return instances.delete(args.id)
        if (cmd === 'cli_info' && args.engine === 'codex' && window.missingFixture) {
          return { engine: 'codex', installed: false, version: null, path: '', configured: null, source: 'auto' }
        }
        if (cmd === 'cli_change' && args.engine === 'claude' && args.action.kind === 'system') {
          managed = false
          return
        }
        if (cmd === 'cli_choose') {
          custom = !args.reset
          return true
        }
        if (cmd === 'pty_create') window.created = args
        if (cmd === 'pty_kill') {
          if (window.failClose) throw new Error('unavailable')
          window.killed ??= []
          window.killed.push(args.id)
        }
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
              browserProfiles: true,
              canSetDefaultBrowser: true,
              platform: linux ? 'linux' : 'darwin',
              cliVersions: !linux,
              appUpdates: true,
              homedir: '/Projects',
              tunnelCapable: linux,
              interrupted: false,
            },
            pty_sessions: [linux ? { ...session, engine: 'codex', cli: { source: 'local', path: '/original/codex' }, environmentKey: 'proxy:cn' } : session],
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
            cli_info: managed && args.engine === 'claude'
              ? { engine: 'claude', installed: true, source: 'managed', version: '1.2.3', path: '/workspace/cli/claude', configured: null }
              : { engine: args.engine, installed: true, version: args.engine === 'codex' ? 'codex-cli 0.180.0' : '2.1.222 (Claude Code)',
              path: toolPath, configured: custom && args.engine === 'codex' ? toolPath : null, source: custom && args.engine === 'codex' ? 'custom' : 'auto' },
            cli_diagnose: { version: 'codex-cli 0.180.0', path: toolPath, networkVersion: 1, loggedIn: true, proxied: true, timeZone: 'Asia/Tokyo' },
            cli_versions: {
              current: managed && args.engine === 'claude' ? '1.2.3' : null,
              previous: args.engine === 'claude' ? '1.1.0' : null,
              installed: ['1.2.3', '1.1.0'],
              system: '/usr/local/bin/' + args.engine,
              systemVersion: '1.0.0',
            },
            git_branch: 'main',
            directory_page: {
              more: false,
              entries: ['src', 'docs', 'README.md', 'package.json'].map((name, i) => ({
                name,
                path: (args.path || cwd) + '/' + name,
                isDirectory: i < 2,
              })),
            },
            read_preview: { kind: 'text', text: '# Studio\n\nExample documentation.\n', next: null },
            session_list: [hist],
            chat_list: [...chats],
            chat_history: { events: [], before: null, skipped: false },
            pty_cwd: cwd,
            pty_create: { ...session, cwd: args.cwd || cwd, id: 'third-' + seq++, engine: args.engine, cli: !args.engine ? undefined
              : managed && args.engine === 'claude' ? { source: 'managed', path: '/workspace/cli/claude' }
              : { source: 'local', path: toolPath } },
            select_directory: cwd,
          }[cmd] ?? null
        )
      },
    }
  }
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
  await id('settings-browser').click()
  const changeBrowser = id('browser-set-default')
  const browserState = id('browser-default-state')
  await expect(changeBrowser).toBeEnabled()
  await changeBrowser.scrollIntoViewIfNeeded()
  await expect(page.locator('.browser-preferences')).toContainText(compact ? 'Desktop & Dock' : '桌面与程序坞')
  if (process.env.TITORA_TOOLS_SNAPSHOTS) await page.locator('.settings-panel').screenshot({
    path: resolve(process.env.TITORA_TOOLS_SNAPSHOTS, compact ? 'mac-browser-en.png' : 'mac-browser-zh.png'),
  })
  await changeBrowser.click()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(changeBrowser).toBeDisabled()
  await page.evaluate(() => window.confirmBrowser(false))
  await expect(changeBrowser).toBeEnabled()
  await changeBrowser.click()
  await page.evaluate(() => window.confirmBrowser(true))
  await expect(browserState).toHaveAttribute('data-state', 'current')
  await expect(changeBrowser).toHaveCount(0)
  await page.evaluate(() => {
    window.defaultBrowser = false
    window.dispatchEvent(new Event('focus'))
  })
  await expect(changeBrowser).toBeEnabled()
  await id('settings-cli').click()
  await expect(id('source-codex')).toContainText(compact ? 'Using local CLI' : '正在使用本机版本')
  await expect(id('source-claude')).toContainText(compact ? 'Using app-managed CLI' : '正在使用应用内版本')
  await expect(id('local-claude')).toBeVisible()
  await expect(id('manage-codex').locator('select')).toBeHidden()
  if (process.env.TITORA_TOOLS_SNAPSHOTS) await page.locator('.settings-panel').screenshot({
    path: resolve(process.env.TITORA_TOOLS_SNAPSHOTS, compact ? 'mac-tools-en.png' : 'mac-tools-zh.png'),
  })
  await id('manage-codex').locator('summary').click()
  await expect(id('manage-codex').locator('select')).toBeVisible()
  assert(!await page.evaluate(() => window.calls.includes('cli_change')))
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
  await expect(id('network-up')).toHaveText('↑126 KB/s')
  await expect(id('network-down')).toHaveText('↓3.4 MB/s')
  await expect(latency).toHaveText(compact ? '1234 ms' : '81 ms')
  const checkBounds = async () => {
    assert(await latency.evaluate(el => {
      const bounds = s => document.querySelector(s).getBoundingClientRect()
      const ms = el.getBoundingClientRect()
      const network = bounds('[data-testid="network-indicator"]')
      const check = bounds('[data-testid="network-check"]')
      const browser = bounds('[data-testid="open-browser"]')
      const rates = bounds('.network-rates')
      return rates.width > 0 && rates.left >= network.left && rates.right <= ms.left &&
        rates.top >= network.top && rates.bottom <= network.bottom && ms.width > 0 && ms.right <= network.right &&
        network.right <= check.left && check.width > 0 && check.right <= browser.left &&
        browser.right <= innerWidth && ms.bottom <= bounds('.titlebar-drag').bottom && el.scrollWidth <= el.clientWidth + 1
    }))
  }
  await checkBounds()
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(id('network-up')).toHaveText('↑—')
  await page.evaluate(() => {
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect(id('network-down')).toHaveText('↓3.4 MB/s')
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
  const test = id('network-check')
  if (process.env.TITORA_NETWORK_SNAPSHOTS) await page.locator('.titlebar-drag').screenshot({
    path: resolve(process.env.TITORA_NETWORK_SNAPSHOTS, compact ? 'check-en.png' : 'check-zh.png'),
  })
  await test.click()
  await expect(test).toBeDisabled()
  await expect(test).toHaveAttribute('aria-busy', 'true')
  await expect(page.locator('.network-panel')).toHaveCount(0)
  await checkBounds()
  await page.evaluate(() => window.finishCheck())
  await expect(test).toHaveAttribute('data-checked', 'true')
  await expect(test).toBeEnabled()
  assert.deepEqual(await page.evaluate(() => window.calls.filter(cmd =>
    ['network_tunnel', 'network_action', 'network_policy'].includes(cmd))), ['network_action'])
  await id('open-browser').click()
  await page.waitForFunction(() => window.calls.includes('browser_open'))
  await id('open-browser').click({ modifiers: ['Shift'] })
  await page.waitForFunction(() => window.lastBrowser?.newWindow)
  await id('browser-options').click()
  await id('instance-create').click()
  await id('instance-name').fill('Tokyo')
  await id('instance-route').selectOption('0')
  await id('instance-node').selectOption('东京 · 01')
  await id('instance-save').click()
  await id('instance-open').click()
  await page.waitForFunction(() => window.lastBrowser?.profile?.node === '东京 · 01')
  await expect(id('instance-open')).toHaveText(compact ? 'Show window' : '切换到窗口')
  const profile = await page.evaluate(() => window.lastBrowser.profile)
  assert.equal(profile.network, '0')
  assert.equal(profile.region, 'exit')
  assert(!('proxyUrl' in profile))
  assert(await page.locator('.browser-preferences').evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  if (process.env.TITORA_TOOLS_SNAPSHOTS) await page.locator('.settings-panel').screenshot({
    path: resolve(process.env.TITORA_TOOLS_SNAPSHOTS, compact ? 'profiles-en.png' : 'profiles-zh.png'),
  })
  await page.keyboard.press('Escape')
  await id('browser-options').click()
  await expect(id('instance-open')).toHaveCount(1)
  await page.getByRole('button', { name: compact ? 'Close profile' : '关闭实例', exact: true }).click()
  await id('confirm-action').click()
  await expect(id('instance-open')).toHaveText(compact ? 'Open' : '打开')
  await page.keyboard.press('Escape')
  await id('open-settings').click()
  await id('settings-cli').click()
  await expect(page.locator('.cli-target select')).toHaveCount(0)
  await id('choose-codex').click()
  await expect(id('versions-codex')).toContainText('.nvm/')
  await expect(id('launch-codex')).toHaveAttribute('title', /[.]nvm.*codex/)
  await expect(id('terminal-tab').locator('[data-source="local"]')).toHaveAttribute('title', /original\/codex/)
  await id('check-codex').click()
  await expect(id('report-codex')).toContainText('Asia/Tokyo')
  assert(await page.locator('.settings-scroll:not([hidden])').last().evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  if (process.env.TITORA_TOOLS_SNAPSHOTS) await page.locator('.settings-panel').screenshot({
    path: resolve(process.env.TITORA_TOOLS_SNAPSHOTS, compact ? 'tools-en.png' : 'tools-zh.png'),
  })
  await page.getByRole('button', { name: compact ? 'Use automatic' : '恢复自动查找' }).click()
  await expect(id('versions-codex')).toContainText('/usr/local/bin/codex')
  await page.evaluate(() => { window.missingFixture = true })
  await page.locator('.tools-summary button').last().click()
  await expect(id('source-codex')).toHaveText(compact ? 'No local CLI detected' : '未检测到本机 CLI')
  await expect(id('versions-codex')).toContainText('command -v codex')
  await expect(id('manage-codex')).toHaveCount(0)
  await expect(id('launch-codex').locator('[data-source="missing"]')).toBeAttached()
  await page.evaluate(() => { window.missingFixture = false })
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: compact ? 'Resume from history' : '选择历史会话' }).click()
  await page.waitForFunction(() => window.created?.resume)
  assert.deepEqual(await page.evaluate(() => window.created), { cwd: '/Projects/studio', engine: 'codex', resume: true })
  assert(await page.evaluate(() => !window.calls.includes('pty_kill')))
  await page.close()
}
async function cliOrigins(browser, compact) {
  const page = await workspace(browser, compact)
  const id = name => page.getByTestId(name)
  const claude = id('launch-claude')
  const local = compact ? 'Local' : '本机'
  const app = compact ? 'In app' : '应用内'
  await expect(claude).toContainText(app)
  await expect(id('launch-codex')).toContainText(local)
  await expect(id('terminal-tab').locator('.cli-origin')).toHaveCount(0)
  await claude.click()
  const tabs = page.locator('[data-testid="terminal-tab"] .cli-origin')
  await expect(tabs).toHaveText(app)
  await expect(tabs).toHaveAttribute('title', /workspace\/cli\/claude/)
  await id('toggle-chat').click()
  await expect(page.locator('.chat-empty button').first()).toContainText(app)
  await page.locator('.chat-empty button').first().click()
  await expect(page.locator('.chat-drawer .cli-origin').first()).toContainText(app)
  const status = page.locator('.workspace-status')
  assert(await status.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
  if (process.env.TITORA_TOOLS_SNAPSHOTS) await status.screenshot({
    path: resolve(process.env.TITORA_TOOLS_SNAPSHOTS, compact ? 'source-en.png' : 'source-zh.png'),
  })
  await id('open-settings').click()
  await id('settings-cli').click()
  await id('local-claude').click()
  await expect(claude).toContainText(local)
  await expect(page.locator('.chat-drawer .cli-origin').first()).toContainText(local)
  await page.keyboard.press('Escape')
  await expect(tabs).toHaveText(app)
  await claude.click()
  await expect(tabs).toHaveText([app, local])
  await expect(tabs.last()).toHaveAttribute('title', /usr\/local\/bin\/claude/)
  if (process.env.TITORA_TOOLS_SNAPSHOTS) await page.screenshot({
    path: resolve(process.env.TITORA_TOOLS_SNAPSHOTS, compact ? 'session-en.png' : 'session-zh.png'),
  })
  await page.close()
}

async function projects(browser, compact) {
  const page = await workspace(browser, compact, compact)
  const rows = page.getByTestId('sidebar-project')
  const tabs = page.getByTestId('terminal-tab')
  const root = rows.filter({ hasText: 'studio' })
  const dir = page.locator('.directory-row').first()
  const createCount = () => page.evaluate(() => window.calls.filter(c => c === 'pty_create').length)
  await root.locator('.project-expand').click()
  await dir.locator('.project-name').click()
  await expect(dir.locator('.project-expand')).toHaveAttribute('aria-expanded', 'true')
  assert.equal(await createCount(), 0)
  await dir.locator('.project-name').dblclick()
  await expect(tabs).toHaveCount(2)
  assert.equal(await createCount(), 1)
  assert.equal(await page.evaluate(() => window.created.cwd), '/Projects/studio/src')
  await expect(dir.locator('.project-expand')).toHaveAttribute('aria-expanded', 'true')
  await page.locator('aside').first().getByText('README.md', { exact: true }).last().click()
  await expect(page.locator('.file-preview')).toBeVisible()
  await expect(tabs.first()).toHaveAttribute('aria-current', 'true')
  await page.keyboard.press('Escape')
  await tabs.last().click()
  await root.locator('.project-name').click()
  await expect(tabs.first()).toHaveAttribute('aria-current', 'true')
  assert.equal(await createCount(), 1)
  await root.locator('.project-new').click()
  await expect(tabs).toHaveCount(3)
  await expect(root.locator('.shell-count')).toHaveText('2')
  await root.locator('.shell-count').click()
  await page.locator('.shell-row').first().press('F2')
  await page.locator('[data-inline-rename]').fill('build')
  await page.keyboard.press('Enter')
  await expect(tabs.first()).toContainText('build')
  await expect(root.locator('.project-name')).toHaveText('studio')
  await root.locator('.project-name').click({ button: 'right' })
  await page.locator('.project-menu').getByText(compact ? 'Pin' : '固定项目', { exact: true }).click()
  await expect(rows).toHaveCount(2)
  await root.locator('.project-expand').click()
  await root.locator('.shell-count').click()
  if (process.env.TITORA_PROJECT_SNAPSHOTS) await page.locator('aside').first().screenshot({
    path: resolve(process.env.TITORA_PROJECT_SNAPSHOTS, compact ? 'projects-en.png' : 'projects-zh.png'),
  })
  await root.locator('.project-close').click()
  await expect(page.locator('.closing-sessions li')).toHaveCount(2)
  if (process.env.TITORA_PROJECT_SNAPSHOTS) await page.locator('dialog').screenshot({
    path: resolve(process.env.TITORA_PROJECT_SNAPSHOTS, compact ? 'close-en.png' : 'close-zh.png'),
  })
  await page.keyboard.press('Escape')
  await expect(tabs).toHaveCount(3)
  assert.equal(await page.evaluate(() => window.calls.includes('pty_kill')), false)
  await root.locator('.project-close').click()
  await page.evaluate(() => { window.failClose = true })
  await page.getByTestId('confirm-action').click()
  await expect(page.locator('dialog [role=alert]')).toBeVisible()
  await expect(tabs).toHaveCount(3)
  await page.evaluate(() => { window.failClose = false })
  await page.getByTestId('confirm-action').click()
  await expect(tabs).toHaveCount(1)
  await expect(tabs).toContainText('src')
  await expect(root.locator('.shell-count')).toHaveCount(0)
  await page.locator('aside').first().getByText('README.md', { exact: true }).first().click()
  await expect(page.locator('dialog .file-preview')).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.locator('dialog')).toHaveCount(0)
  await expect(tabs).toHaveCount(1)
  assert.equal(await createCount(), 2)
  assert.equal(await page.evaluate(() => window.killed.length), 2)
  const child = rows.filter({ hasText: 'src' })
  await child.locator('.project-close').click()
  await page.getByTestId('confirm-action').click()
  await expect(tabs).toHaveCount(0)
  await expect(rows).toHaveCount(1)
  await page.locator('.recent-projects').click()
  await child.locator('.project-close').click()
  await expect(child).toHaveCount(0)
  assert.equal(await page.evaluate(() => window.killed.length), 3)
  await page.close()
}

async function linuxInput(browser) {
  const page = await workspace(browser, false, true)
  const terminal = page.locator('.xterm-helper-textarea').first()
  await terminal.focus()
  const writes = () => page.evaluate(() => window.terminalWrites.join(''))
  // WebKit may follow compositionend with insertText after keyup, or issue
  // several Process keydowns before a single input-method commit.
  const compose = (word, echo = false) => terminal.evaluate((input, { word, echo }) => {
    const key = type => {
      const event = new KeyboardEvent(type, { key: 'Process', bubbles: true, cancelable: true })
      Object.defineProperty(event, 'keyCode', { value: 229 })
      input.dispatchEvent(event)
    }
    const ime = (type, data) => input.dispatchEvent(new CompositionEvent(type, { bubbles: true, data }))
    key('keydown')
    ime('compositionstart', '')
    ime('compositionupdate', 'zhong')
    const preview = () => input.parentElement.querySelector('.composition-view.active')
    if (preview()?.textContent !== 'zhong') throw new Error('Missing IME preedit')
    input.value += word
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertCompositionText', data: word, bubbles: true, isComposing: true }))
    ime('compositionend', word)
    if (preview()) throw new Error('Stale IME preedit')
    key('keyup')
    if (echo) input.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: word, bubbles: true, composed: true }))
    return new Promise(resolve => setTimeout(resolve, 30))
  }, { word, echo })

  await compose('你好，世界', true)
  await expect.poll(writes, { timeout: 900 }).toBe('你好，世界')
  await compose('你好，世界')
  await compose('')
  await compose('中文')
  await page.keyboard.type('bookkeeper')
  await expect.poll(writes).toBe('你好，世界你好，世界中文bookkeeper')
  await terminal.evaluate(input => {
    for (let i = 0; i < 3; ++i) {
      const e = new KeyboardEvent('keydown', { key: 'Process', bubbles: true })
      Object.defineProperty(e, 'keyCode', { value: 229 })
      input.dispatchEvent(e)
    }
    input.value += '拼音'
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: '拼音', bubbles: true, composed: true }))
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Process', bubbles: true }))
    return new Promise(resolve => setTimeout(resolve, 30))
  })
  await expect.poll(writes).toBe('你好，世界你好，世界中文bookkeeper拼音')
  await page.keyboard.down('z')
  await page.keyboard.down('z')
  await page.keyboard.up('z')
  await terminal.evaluate(input => {
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: { files: [], getData: () => '粘贴一次' } })
    input.dispatchEvent(paste)
  })
  await expect.poll(writes).toBe('你好，世界你好，世界中文bookkeeper拼音zz粘贴一次')
  // WebKitGTK 2.52 emits this sequence for commits after clearing preedit
  // and for direct commits that have no matching compositionstart.
  await compose('')
  await terminal.evaluate(input => {
    for (const data of ['你好', '你好', '一段中文，只有一遍。']) {
      const e = new KeyboardEvent('keydown', { key: 'Process', bubbles: true })
      Object.defineProperty(e, 'keyCode', { value: 229 })
      input.dispatchEvent(e)
      input.value += data
      input.dispatchEvent(new InputEvent('input', { inputType: 'insertFromComposition', data, bubbles: true, isComposing: true }))
      input.dispatchEvent(new CompositionEvent('compositionend', { data, bubbles: true }))
    }
  })
  await expect.poll(writes).toBe('你好，世界你好，世界中文bookkeeper拼音zz粘贴一次你好你好一段中文，只有一遍。')
  await page.close()
}

async function main() {
  if (process.argv.includes('--linux-fixture')) {
    process.stdout.write(`(${workspaceFixture()})([false, true])`)
    return
  }
  for (const engine of ['webkit', 'chrome']) {
    const browser = engine === 'webkit' ? await webkit.launch() : await chromium.launch({ channel: 'chrome' })
    try {
      await linuxInput(browser)
      for (const compact of [false, true]) {
        await projects(browser, compact)
        await cliOrigins(browser, compact)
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
