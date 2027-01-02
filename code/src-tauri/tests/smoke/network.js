window.checkNetwork = async waitFor => {
  const { pty, network, nodes } = window.api
  const assert = (ok, label) => { if (!ok) throw Error(label) }
  const id = () => crypto.randomUUID()
  const field = name => document.querySelector('[data-testid="' + name + '"]')
  const click = name => field(name).click()
  const apply = async () => {
    await waitFor(() => field('apply-route') && !field('apply-route').disabled, 'route draft')
    click('apply-route')
  }
  const profile = { proxyUrl: window.testSubscription + '/subscription', tunnelUrl: '', region: 'jp', exitIp: '' }
  const ip = async () => (await network.state()).appProxy.actualIp
  const success = async (op, label) => {
    const result = await op
    assert(result.success, label + ' ' + result.error)
  }
  assert(window.api.mihomo, 'Missing Mihomo bundle')
  for (const name of ['open-browser', 'network-indicator']) {
    assert(document.querySelector('[data-testid="' + name + '"]')?.getClientRects().length, 'Missing toolbar action ' + name)
  }
  document.querySelector('[data-testid="open-settings"]').click()
  await waitFor(() => document.querySelector('.mihomo-settings .subscription-entry input'), 'network settings')
  const windows = window.api.platform === 'win32'
  const step = label => { if (windows) document.title = 'TitoraTest:STEP ' + label }
  if (window.api.platform === 'linux' || windows) {
    step('settings')
    document.querySelector('[data-testid="settings-browser"]').click()
    await waitFor(() => ['current','other'].includes(document.querySelector('[data-testid="browser-default-state"]')?.dataset.state), 'read desktop browser defaults')
    click('settings-network')
    await waitFor(() => field('settings-policy') && !field('settings-policy').disabled, 'network pages')
    click('settings-policy')
    await waitFor(() => document.querySelector('.policy-body textarea'), 'desktop routing rules')
  }
  document.querySelector('.settings-close').click()
  const saved = window.testProjects && sessionStorage.getItem('projects') && await network.profile()
  const catalog = saved ? await nodes.get(saved.choice.id) : await nodes.import(id(), profile)
  assert(catalog.nodes.join() === 'Tokyo A,新加坡 B,Offline,Bad gateway', 'catalog')
  const choice = index => ({ id: catalog.id, nodes: catalog.nodes[index] })
  profile.choice = choice(0)
  const checkProfiles = async () => {
    if (!window.api.browserProfiles) return
    const { browser } = window.api
    const networkId = (await network.profiles()).selected
    assert(networkId, 'saved network ID')
    const named = [0, 1].map(i => ({ id: id(), name: 'Fixture ' + i, network: networkId, node: choice(i).nodes, region: 'exit' }))
    const url = 'http://exit.test/browser'
    try {
      for (const p of named) await success(browser.open(url, false, p), 'open independent proxy ' + p.name)
      assert((await browser.instances()).length === 2, 'independent proxy sessions')
      await success(browser.open(url, true, named[1]), 'second window in Singapore')
      await browser.stop(named[0].id)
      assert((await browser.instances()).join() === named[1].id, 'independent shutdown')
      assert(await ip() === '198.51.100.1', 'workspace still in Tokyo')
      assert((await browser.open(url, false, { ...named[0], node: 'unavailable' })).error, 'reject missing exit')
    } finally {
      for (const p of named) {
        await browser.stop(p.id)
        await browser.remove(p.id)
      }
    }
  }
  if (window.api.platform === 'linux' || windows) {
    assert(window.api.deviceTunnel && window.api.browser, 'desktop capabilities')
    profile.region = 'exit'
    step('subscription')
    const delays = await nodes.measure(id(), catalog.id, 'nodes', undefined, () => {})
    assert(delays.some(n => n.name === choice(0).nodes && n.delay != null), 'desktop latency check')
    await success(network.save(profile), 'save subscription')
    await success(nodes.resume(), 'connect subscription')
    assert(await ip() === '198.51.100.1', 'first exit')
    step('browser profiles')
    await checkProfiles()
    assert((await network.state()).regional.timeZone === 'Asia/Tokyo', 'desktop exit time zone')
    const checkTool = async (zone, expected) => {
      if (window.testProjects) return
      const info = await window.api.cli.getInfo('codex', false)
      assert(info.source === 'auto' && info.path.replaceAll('\\', '/').includes('/titora-cli-fixture-'), 'isolated CLI fixture')
      const result = await window.api.cli.diagnose('codex')
      assert(result.proxied && result.timeZone === zone && result.loggedIn === expected, 'CLI environment ' + zone)
      assert(!JSON.stringify(result).includes('127.0.0.1'), 'no proxy credentials in CLI report')
    }
    step('local CLI')
    await checkTool('Asia/Tokyo', true)
    const checkMode = async mode => {
      document.querySelector('[data-testid="network-indicator"]').click()
      await waitFor(() => document.querySelector('[data-testid="active-routing"]')?.dataset.mode === mode, 'active routing ' + mode)
      document.querySelector('[data-testid="network-indicator"]').click()
      await waitFor(() => !document.querySelector('.node-menu'), 'close menu')
    }
    await checkMode('rules')
    const ms = field('network-latency')
    assert(ms?.textContent.endsWith(' ms') && ms.getBoundingClientRect().right <= field('open-browser').getBoundingClientRect().left, 'toolbar latency visible')
    click('network-indicator')
    await waitFor(() => field('scope-system') && field('scope-tun'), 'desktop scope controls')
    if (!windows) {
      click('scope-system')
      await apply()
      await waitFor(() => field('active-scope')?.dataset.scope === 'system', 'system proxy enabled')
      await waitFor(() => !field('scope-app').disabled, 'scope control ready')
      click('scope-app')
      await apply()
      await waitFor(() => field('active-scope')?.dataset.scope === 'app', 'system proxy released')
    }
    click('network-indicator')
    step('open browser')
    document.querySelector('[data-testid="open-browser"]').click()
    const untilOpen = performance.now() + (windows ? 12000 : 5000)
    while (!await window.api.browser.hasWindows()) {
      assert(performance.now() < untilOpen, 'desktop toolbar opens the browser')
      await new Promise(resolve => setTimeout(resolve, 25))
    }
    // A second request must reach the same process after the home page.
    await success(window.api.browser.open('http://exit.test/browser'), 'open desktop browser')
    assert(await window.api.browser.hasWindows(), 'browser owner active')
    if (!windows) {
      await success(window.api.deviceRoute(true, true), 'GNOME proxy with in-memory settings')
      assert((await network.state()).appProxy.tunnel.system, 'system proxy active')
      assert(!(await window.api.deviceRoute(true, false)).success, 'TUN cannot overlap desktop proxy')
      await success(window.api.deviceRoute(false), 'restore GNOME settings')
    }
    await window.api.browser.closeAll()
    assert(!await window.api.browser.hasWindows(), 'browser closed')
    step('open PowerShell')
    const shell = await pty.create({ cwd: window.testProject })
    assert(shell.id && shell.environmentKey === 'proxy:jp', 'proxied shell')
    let output = ''
    const token = id()
    const off = pty.subscribe(shell.id, token, data => {
      output += data
      if (windows && data.includes('\x1b[6n')) pty.write(shell.id, '\x1b[1;1R')
      pty.consumed(shell.id, token, data.length)
    })
    const check = async last => {
      output = ''
      pty.write(shell.id, (windows ? 'curl.exe' : '/usr/bin/curl') + ' -q -fsS --max-time 3 http://exit.test/ip\r')
      await waitFor(() => output.includes('198.51.100.' + last), 'desktop shell exit ' + last)
    }
    try {
      if (windows) {
        step('wait for PowerShell prompt')
        await waitFor(() => output.includes('PS ') && output.includes('>'), 'PowerShell prompt')
      }
      step('first exit')
      await check(1)
      const version = (await network.state()).version
      assert(!(await nodes.select(choice(1), { version: version + 1, mode: 'global' })).success, 'reject stale draft')
      await success(nodes.select(choice(1), { version, mode: 'global' }), 'switch node and mode')
      await checkMode('global')
      assert((await network.state()).regional.timeZone === 'Asia/Singapore', 'desktop exit time zone changed')
      step('second exit')
      await checkTool('Asia/Singapore', false)
      await check(2)
      assert(!(await nodes.select(choice(3), { version: (await network.state()).version, mode: 'rules' })).success, 'reject broken exit')
      await checkMode('global')
      assert(await ip() === '198.51.100.2', 'preserve working exit')
      await check(2)
      const saved = await network.access()
      await network.policy({ ...saved.policy, mode: 'global', extras: true }, saved.revision)
      await checkMode('global')
      await check(2)
    } finally {
      off()
      if (windows) step('PowerShell output length ' + output.length)
      step('close PowerShell')
      await pty.killAll()
    }
    step('stop network')
    await success(network.stop(), 'stop subscription')
    await success(network.enable({ ...profile, choice: undefined, proxyUrl: window.testSubscription }), 'fixed HTTP proxy')
    assert(await ip() === '203.0.113.8', 'fixed exit')
    await success(network.stop(), 'stop fixed proxy')
    assert((await network.state()).phase === 'off', 'restore system network')
    return
  }
  if (window.testProjects) return window.soakProjects({ profile, choice, ip, success, assert, waitFor })
  if (window.testSoakSeconds) return window.soakNetwork({ profile, choice, ip, success, assert })
  const { browser } = window.api
  let checks = 0
  async function checkPage(url, expected) {
    await success(browser.open(url), 'open browser')
    const deadline = performance.now() + 9000
    let status
    do {
      window.testBrowserStatus = undefined
      document.title = 'TitoraTest:BROWSER ' + ++checks
      await waitFor(() => window.testBrowserStatus != null, 'browser probe')
      status = window.testBrowserStatus
      if (status === expected) return
      if (status < 0) break
      await new Promise(resolve => setTimeout(resolve, 60))
    } while (performance.now() < deadline)
    throw Error('browser expected ' + expected + ', got ' + status)
  }
  assert(!await browser.hasWindows(), 'lazy browser')
  assert((await browser.open('file:///etc/hosts')).error && !await browser.hasWindows(), 'reject file')
  document.querySelector('[data-testid="open-browser"]').click()
  const opened = performance.now() + 3000
  while (!await browser.hasWindows()) {
    assert(performance.now() < opened, 'toolbar opens browser')
    await new Promise(resolve => setTimeout(resolve, 25))
  }
  await browser.closeAll()
  await checkPage(window.testSubscription + '/browser', 1)
  await checkPage(window.testSubscription + '/shared', 4)
  for (let index = 2; index < 6; index++) await success(browser.open(window.testSubscription + '/slow'), 'add tab')
  assert((await browser.open(window.testSubscription + '/browser')).error, 'bounded tab count')
  await success(browser.openEmpty(), 'focus existing window at limit')
  await browser.closeAll()
  await checkPage(window.testSubscription + '/browser', 1)
  const login = window.api.login
  const signIn = async engine => {
    const result = await login.start(id(), engine)
    assert(result.success, engine + ' login ' + result.error)
  }
  const historyCount = (await window.api.session.list()).length
  await signIn('codex')
  await signIn('claude')
  assert(await browser.hasWindows(), 'login does not close ordinary pages')
  await checkPage(window.testSubscription + '/shared', 4)
  assert((await window.api.session.list()).length === historyCount, 'no recorded login output')
  let progress = 0
  const times = await nodes.measure(id(), catalog.id, 'nodes', undefined, n => { progress = n })
  await waitFor(() => progress === 4, 'delay progress')
  assert(times.filter(t => choice(0).nodes === t.name || choice(1).nodes === t.name).every(t => t.delay != null) && times.at(-1).delay === null && times.filter(t => t.name === 'Offline' || t.name === 'Bad gateway').every(t => t.delay === null), 'delays ' + JSON.stringify(times))
  const initial = await network.access()
  assert(await window.api.network.service('check') === 'ready' && !initial.policy.extras && !initial.policy.fixed, 'safe network defaults')
  profile.region = 'exit'
  await success(network.save(profile), 'save')
  await success(nodes.resume(), 'connect')
  assert(await ip() === '198.51.100.1', 'exit 1')
  await checkProfiles()
  const first = await network.state()
  assert(await network.traffic(first.version + 1) === null, 'no stale rate sample')
  if (!document.hidden) {
    const rate = name => field(name)?.textContent || ''
    await waitFor(() => ['network-up', 'network-down'].every(name => rate(name).endsWith('B/s')), 'live Mihomo rates')
    await success(network.testConnectivity(), 'local traffic for meter')
    await waitFor(() => ['network-up', 'network-down'].every(name => /[1-9]/.test(rate(name))), 'traffic in both directions')
  }
  assert(first.regional.source === 'exit' && first.regional.locale === 'ja-JP' &&
    first.regional.timeZone === 'Asia/Tokyo' && first.regional.id === 'jp', 'verified regional settings')
  const blocked = new URL(window.testSubscription).port
  const nextPolicy = { ...initial.policy, extras: true, fixed: true, port: Number(blocked) }
  const rejected = async promise => promise.then(() => false, () => true)
  assert(await rejected(network.policy(nextPolicy, initial.revision)), 'refuse occupied port')
  assert((await network.access()).revision === initial.revision && await ip() === '198.51.100.1', 'preserve live policy')
  assert(await rejected(network.policy({ ...nextPolicy, rules: 'reject invalid,target' }, initial.revision)), 'refuse malformed rule')
  nextPolicy.port = 29000 + Math.floor(Math.random() * 10000)
  nextPolicy.rules = 'reject denied.test\nproxy *.example.test\ndirect 192.0.2.0/24'
  await network.policy(nextPolicy, initial.revision)
  const effective = await network.state()
  assert(effective.appProxy.access.port === nextPolicy.port && !effective.appProxy.access.lan, 'local export only')
  assert(await network.copy('secret', effective.version) == null, 'no secret in IPC')
  assert(!JSON.stringify(effective).includes('credential'), 'no credentials in status')
  assert(await rejected(network.copy('lanKey', effective.version)), 'LAN secret unavailable')
  assert(await rejected(network.share('127.0.0.1', effective.version)), 'refuse loopback as LAN')
  assert(await rejected(network.policy(nextPolicy, initial.revision)), 'stale policy rejected')
  const active = await network.access()
  await network.policy({ ...nextPolicy, rules: 'reject exit.test' }, active.revision, true)
  const rotated = await network.state()
  assert(rotated.appProxy.actualIp === '198.51.100.1', 'probe has separate route')
  assert(await rejected(network.copy('secret', effective.version)), 'old generation rejected after rotation')
  assert(!(await window.api.deviceRoute(true, true)).success, 'web route honors rejection')
  await network.policy(nextPolicy, (await network.access()).revision)
  await success(window.api.deviceRoute(true, true), 'system web proxy with mock service')
  assert((await network.state()).appProxy.tunnel.system, 'system mode')
  assert(await window.api.network.service('unregister') === 'busy', 'lease prevents unregister')
  assert(!(await window.api.deviceTunnel(true)).success, 'system excludes TUN')
  await success(window.api.deviceRoute(false), 'release web proxy')
  const configured = await network.access()
  await network.policy({ ...configured.policy, fixed: false, mode: 'global' }, configured.revision)
  assert(!(await network.state()).appProxy.access.port, 'external port retired')
  assert(await rejected(network.copy('secret', effective.version)), 'stale credential rejected')
  assert(!await browser.hasWindows(), 'session closed on route activation')
  await checkPage('http://exit.test/browser', 2)
  // Drive the real picker, including the failed candidate and rollback paths.
  click('network-indicator')
  await waitFor(() => field('pick-node'), 'node selector')
  click('pick-node')
  const row = name => [...document.querySelectorAll('.node-menu .node-row')].find(el => el.title === name)
  const selected = name => row(name)?.getAttribute('aria-pressed') === 'true' && !row(name).disabled
  const search = async name => {
    const input = document.querySelector('.node-menu input[type=search]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, name)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await waitFor(() => document.querySelectorAll('.node-menu .node-row').length === (name ? 1 : 4) &&
      (!name || row(name)), 'search ' + name)
  }
  await waitFor(() => selected(choice(0).nodes), 'node picker ready')
  await search('Offline')
  click('node-auto')
  await waitFor(() => document.querySelector('.node-picker .node-error'), 'unavailable match')
  assert(await ip() === '198.51.100.1', 'no matching node keeps current exit')
  await search(choice(1).nodes)
  click('node-auto')
  await waitFor(() => document.querySelector('.node-menu .node-saved')?.textContent.includes(choice(1).nodes), 'confirm automatic selection')
  assert(await ip() === '198.51.100.1' && await browser.hasWindows(), 'hold until confirmation')
  await apply()
  await waitFor(() => field('confirm-node-switch'), 'browser warning')
  click('confirm-node-switch')
  await waitFor(() => selected(choice(1).nodes), 'pick matching node')
  assert(await ip() === '198.51.100.2', 'verified automatic exit')
  await search('')
  const filter = document.querySelector('.node-summary input')
  filter.click()
  await waitFor(() => !row('Offline') && row(choice(0).nodes), 'hide unavailable')
  filter.click()
  await waitFor(() => row(choice(3).nodes), 'show unavailable')
  row(choice(3).nodes).click()
  await apply()
  await waitFor(() => document.querySelector('.node-kept')?.textContent.includes(choice(1).nodes), 'rollback message')
  assert(await ip() === '198.51.100.2', 'kept previous exit')
  row(choice(0).nodes).click()
  await apply()
  await waitFor(() => selected(choice(0).nodes), 'restore initial exit')
  assert(!document.querySelector('.node-kept'), 'old error cleared')
  click('network-indicator')
  document.querySelector('[data-testid="open-settings"]').click()
  await waitFor(() => document.querySelector('.mihomo-settings .node-row'), 'load saved picker')
  const draftSearch = document.querySelector('.mihomo-settings input[type=search]')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(draftSearch, choice(1).nodes)
  draftSearch.dispatchEvent(new Event('input', { bubbles: true }))
  await waitFor(() => document.querySelectorAll('.mihomo-settings .node-row').length === 1, 'filter draft')
  click('node-auto')
  await waitFor(() => document.querySelector('.mihomo-settings .node-row[aria-pressed=true]')?.title === choice(1).nodes, 'pick draft')
  assert(await ip() === '198.51.100.1' && (await network.profile()).choice.nodes === choice(0).nodes, 'draft is isolated')
  // Discard the unsaved node selection, then add a second encrypted profile.
  const enter = (input, value) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }
  const original = await network.profile()
  click('profile-add')
  await waitFor(() => field('profile-confirm'), 'protect unsaved changes')
  click('profile-confirm')
  await waitFor(() => field('profile-editor').value === '' && !field('profile-name').matches(':disabled'), 'new profile')
  enter(field('profile-name'), 'Alternate')
  enter(document.querySelector('.subscription-entry input'), window.testSubscription + '/alternate')
  const refresh = () => document.querySelector('.subscription-entry button')
  await waitFor(() => refresh() && !refresh().disabled, 'import available')
  refresh().click()
  await waitFor(() => document.querySelector('.node-row[aria-pressed=true]')?.title === choice(1).nodes, 'imported alternate')
  click('profile-save')
  await waitFor(() => field('profile-editor').options.length === 2 && field('profile-editor').value &&
    !field('profile-editor').matches(':disabled'), 'saved alternate')
  const list = await network.profiles()
  const alt = list.items.find(item => item.name === 'Alternate')
  assert(alt && !JSON.stringify(list).includes(window.testSubscription), 'redacted profile summaries')
  assert(list.selected === original.key.id && await ip() === '198.51.100.1', 'save while connected')
  assert(!(await network.remove(original.key)).success, 'active deletion blocked')
  refresh().click()
  await waitFor(() => document.querySelectorAll('.node-row').length === 1 && field('profile-save').disabled, 'missing node blocks update')
  assert(!document.querySelector('.node-row[aria-pressed=true]'), 'no silent replacement')
  refresh().click()
  await waitFor(() => document.querySelector('.network-feedback')?.textContent.includes('subscription') && !field('profile-editor').disabled, 'failed update')
  assert((await network.profile(alt.key.id)).choice.nodes === choice(1).nodes, 'previous snapshot intact')
  document.querySelector('.settings-close').click()
  await waitFor(() => field('confirm-action'), 'confirm discard on close')
  click('confirm-action')
  await waitFor(() => !document.querySelector('.settings-panel'), 'closed settings')
  click('network-indicator')
  const switchTo = async (entry, expected) => {
    await waitFor(() => field('profile-switch')?.options.length === 2 && !field('profile-switch').disabled, 'profile menu ready')
    const picker = field('profile-switch')
    picker.value = entry.key.id
    picker.dispatchEvent(new Event('change', { bubbles: true }))
    await apply()
    try {
      await waitFor(() => field('profile-switch')?.value === entry.key.id && !field('profile-switch').disabled &&
        document.querySelector('.node-exit')?.textContent.includes(expected), 'quick switch ' + entry.name)
    } catch {
      throw Error('quick switch ' + entry.name + ' ip=' + await ip() + ' menu=' + document.querySelector('.node-menu')?.textContent)
    }
  }
  await switchTo(alt, '198.51.100.2')
  assert((await network.profile()).name === 'Alternate', 'persist successful switch')
  await switchTo(original, '198.51.100.1')
  click('network-indicator')
  const previous = await network.profile(alt.key.id)
  const next = await nodes.import(id(), previous)
  await success(network.save({ ...previous, choice: { ...previous.choice, id: next.id } }), 'save new revision')
  assert(!(await network.switchProfile(alt.key)).success, 'reject stale revision')
  const updated = await network.profile(alt.key.id)
  assert(updated.key.id === alt.key.id && updated.key.revision !== alt.key.revision, 'stable id, new revision')
  await success(network.remove(updated.key), 'delete alternate')
  assert((await network.profiles()).items.length === 1 && await ip() === '198.51.100.1', 'delete preserved active')
  await checkPage('http://exit.test/browser', 2)
  if (window.api.updates) {
    const api = window.api.updates
    const req = id()
    let stage
    const check = api.run(req, { kind: 'check' }, event => { stage = event.stage }).then(() => '', String)
    await waitFor(() => stage === 'checking', 'checking for updates')
    const second = await api.run(id(), { kind: 'check' }, () => {}).then(() => '', String)
    assert(second === 'update_busy', 'reject concurrent update')
    await api.cancel(req)
    assert(await check === 'cancelled', 'cancel pending update')
    assert(!(await api.run(id(), { kind: 'inspect' }, () => {})).cached.length, 'cancel cleanup')
  }
  if (window.api.cliVersions) {
    const cli = window.api.cliVersions
    const request = id()
    let stage
    const result = cli.change(request, 'claude', { kind: 'install', version: '2.1.222' },
      update => { stage = update.stage }).then(() => '', String)
    await waitFor(() => stage === 'downloading', 'CLI install progress')
    const concurrent = await cli.change(id(), 'codex', { kind: 'system' }, () => {}).then(() => '', String)
    assert(concurrent === 'install_busy', 'Concurrent installer rejected')
    await cli.cancel(request)
    assert(await result === 'cancelled', 'Cancel pending CLI install')
    assert(!(await cli.list('claude')).installed.length, 'Discard partial CLI package')
  }
  click('cli-login')
  await waitFor(() => document.querySelector('[data-testid="login-claude"]'), 'login panel')
  click('login-claude')
  await waitFor(() => document.querySelector('[data-testid="login-success"]'), 'private login under proxy')
  click('cli-login')
  await browser.closeAll()
  const request = '00000000-0000-0000-0000-000000000000' // Hold the offline CLI open.
  const waiting = login.start(request, 'codex')
  const until = performance.now() + 3000
  while (!await browser.hasWindows()) {
    assert(performance.now() < until, 'login window')
    await new Promise(resolve => setTimeout(resolve, 15))
  }
  assert(!(await login.start(id(), 'claude')).success, 'one pending login')
  await login.cancel(request)
  assert(!(await waiting).success && !await browser.hasWindows(), 'cancel cleans up login')
  await signIn('codex')
  await checkPage('http://exit.test/browser', 2)
  document.querySelector('[data-testid="network-indicator"]').click()
  await waitFor(() => document.querySelector('.node-exit')?.textContent.includes('198.51.100.1'), 'verified indicator')
  await waitFor(() => field('scope-tun'), 'device tunnel action')
  click('scope-tun')
  assert((await network.state()).appProxy.tunnel.phase === 'off', 'confirm before device change')
  await apply()
  await waitFor(() => field('active-scope')?.dataset.scope === 'tun', 'lease confirmed')
  assert(!(await window.api.deviceTunnel(true)).success, 'no duplicate owner')
  await waitFor(() => !field('scope-app').disabled, 'scope control ready')
  click('scope-app')
  await apply()
  await waitFor(() => field('active-scope')?.dataset.scope === 'app', 'lease released')
  assert(await ip() === '198.51.100.1', 'app proxy preserved')
  document.querySelector('[data-testid="network-indicator"]').click()
  const shell = await pty.create({ cwd: window.testProject })
  assert(shell.environmentKey === 'proxy:jp' && shell.timeZone === 'Asia/Tokyo', 'shell environment')
  let output = ''
  const token = id()
  const off = pty.subscribe(shell.id, token, data => {
    output += data
    pty.consumed(shell.id, token, data.length)
  })
  async function checkShell(last) {
    output = ''
    pty.write(shell.id, (windows ? 'curl.exe' : '/usr/bin/curl') + ' -q -fsS --max-time 3 http://exit.test/ip\r')
    await waitFor(() => output.includes('198.51.100.' + last), 'shell via exit ' + last)
  }
  await checkShell(1)
  let sequence = 0
  const power = async kind => {
    const name = kind + ' ' + ++sequence
    document.title = 'TitoraTest:POWER ' + name
    await waitFor(() => window.testPower === name, name)
  }
  if (window.api.system) {
    await success(window.api.deviceTunnel(true), 'lease before sleep')
    let current = await network.state()
    const version = current.version
    const stop = network.onChange(next => { current = next })
    const probeMarker = async (path, marker) => {
      output = ''
      pty.write(shell.id, '/usr/bin/curl -q -fsS --max-time 3 http://exit.test/' + path + '\r')
      await waitFor(() => output.includes(marker), marker)
    }
    await probeMarker('arm-probe', 'armed-712')
    const pending = network.testConnectivity()
    await probeMarker('await-probe', 'pending-712')
    await power('sleep')
    let timer
    try {
      const result = await Promise.race([
        pending,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error('Sleep left a manual probe running')), 1500)
        }),
      ])
      assert(!result.success, 'sleep cancels manual probe')
    } finally {
      clearTimeout(timer)
    }
    assert(!(await pty.create({ cwd: window.testProject })).id, 'new shell blocked while asleep')
    assert((await network.state()).phase === 'connecting', 'sleep gates existing clients')
    await power('wake')
    await power('sleep')
    await power('wake')
    await power('wake')
    await waitFor(() => current.phase === 'on' && current.appProxy.tunnel.phase === 'off', 'wake without TUN')
    assert(current.version === version && current.appProxy.actualIp === '198.51.100.1', 'reused verified proxy')
    await checkShell(1)
    stop()
  }
  await success(window.api.deviceTunnel(true), 'lease for staged switch')
  output = ''
  pty.write(shell.id, '/usr/bin/curl -q -s -o /dev/null -w "%{http_code}" -x "${HTTP_PROXY#*@}" --max-time 3 http://exit.test/ip\r')
  await waitFor(() => output.includes('407'), 'proxy rejects unauthenticated requests')
  const switching = login.start(id(), 'claude')
  await new Promise(resolve => setTimeout(resolve, 90))
  await success(nodes.select(choice(1)), 'switch')
  assert(!(await switching).success, 'switch interrupts a pending login')
  assert(!await browser.hasWindows(), 'old pages retired before switch')
  await checkPage('http://exit.test/browser', 3)
  await checkPage(window.testSubscription + '/browser', 1)
  await checkShell(2)
  const second = await network.state()
  assert(second.regional.locale === 'en-SG' && second.appProxy.key !== shell.environmentKey, 'exit changes region')
  const nextShell = await pty.create({ cwd: window.testProject })
  assert(nextShell.environmentKey === 'proxy:sg' && nextShell.timeZone === 'Asia/Singapore', 'new shell region')
  output = ''
  pty.write(shell.id, 'echo "$TZ|$LANG|$LC_ALL"\r')
  await waitFor(() => output.includes('Asia/Tokyo|ja_JP.UTF-8|ja_JP.UTF-8'), 'old shell keeps original locale')
  assert(!(await nodes.select(choice(3))).success && await ip() === '198.51.100.2', 'reject 502 exit')
  assert((await network.state()).appProxy.tunnel.phase === 'on', 'preserved lease after failed switch')
  assert(await browser.hasWindows(), 'preserved browser after failed switch')
  await success(window.api.deviceTunnel(false), 'release after staged switch')
  const chat = window.api.chat
  const session = await chat.create(window.testProject, 'codex')
  let done
  const release = chat.onEnd(e => { done = e })
  await chat.send(session.id, 'network')
  await waitFor(() => done, 'Chat proxy')
  assert(done.ok, 'Chat exit 2')
  release()
  await chat.delete(session.id)
  assert(!(await nodes.select({ ...choice(0), id: id() })).success, 'stale choice')
  assert(!(await network.enable({ ...await network.profile(), exitIp: '192.0.2.7' })).success, 'wrong IP')
  assert(await ip() === '198.51.100.2' && (await network.profile()).choice.nodes === choice(1).nodes, 'rollback')
  assert(await browser.hasWindows(), 'preserved browser after wrong exit without TUN')
  await checkPage(window.testSubscription + '/shared', 4)
  await checkShell(2)
  const job = id()
  const pending = nodes.import(job, { ...profile, proxyUrl: window.testSubscription + '/slow' }).catch(String)
  await new Promise(resolve => setTimeout(resolve, 80))
  await nodes.cancel(job)
  assert(await pending === 'cancelled', 'cancel subscription')
  const oversized = await nodes.import(id(), { ...profile, proxyUrl: window.testSubscription + '/oversize' }).catch(String)
  assert(oversized === 'request_failed', 'oversize')
  await success(network.testConnectivity(), 'test')
  await success(window.api.deviceTunnel(true), 'leased before crash')
  let status = await network.state()
  const unsubscribe = network.onChange(s => { status = s })
  const version = status.version
  await success(browser.openEmpty(), 'browser before crash')
  document.title = 'TitoraTest:CRASH 1'
  await waitFor(() => status.version > version && status.phase === 'on', 'core recovery')
  assert(status.appProxy.tunnel.phase !== 'on', 'no silent device reactivation')
  assert(!await browser.hasWindows(), 'browser closed on core failure')
  await checkShell(2)
  document.title = 'TitoraTest:CRASH 2'
  await waitFor(() => status.phase === 'error', 'bounded restarts')
  assert(!(await pty.create({ cwd: window.testProject })).id, 'no direct fallback')
  assert((await browser.openEmpty()).error && !await browser.hasWindows(), 'no browser fallback')
  await success(nodes.resume(), 'manual retry')
  await checkShell(2)
  const fixed = { ...profile, choice: undefined, proxyUrl: window.testSubscription, exitIp: '203.0.113.8' }
  assert(!(await network.enable({ ...fixed, exitIp: '192.0.2.9' })).success, 'reject unverified replacement')
  await checkShell(2)
  await success(network.enable(fixed), 'replace with fixed proxy')
  assert(await ip() === fixed.exitIp, 'fixed exit')
  assert((await network.state()).regional.source === 'unresolved', 'ignore region from a different exit IP')
  if (window.api.system) {
    await power('sleep')
    await power('wake')
    await waitFor(() => status.phase === 'error', 'reject changed exit on wake')
    assert(!(await pty.create({ cwd: window.testProject })).id, 'no direct fallback after wake mismatch')
    await success(nodes.resume(), 'manual recovery after mismatch')
    assert(await ip() === fixed.exitIp, 'restored verified proxy after wake mismatch')
  }
  unsubscribe()
  off()
  await pty.killAll()
  await success(window.api.deviceTunnel(true), 'lease fixed proxy')
  await success(browser.openEmpty(), 'open before stop')
  await success(network.stop(), 'stop')
  assert(!await browser.hasWindows(), 'retire browser on disconnect')
  assert((await network.state()).appProxy.tunnel.phase === 'off', 'lease released before disconnect')
  assert(!(await window.api.deviceTunnel(true)).success, 'cannot enable on unverified route')
  assert((await network.state()).phase === 'off', 'system network')
}
