// Debug-only. Two real CLIs use an isolated HOME and a loopback provider.
// Shell output still follows the regular React -> xterm subscription path.
window.soakProjects = async ({ profile, choice, ip, success, assert, waitFor }) => {
  const { chat, network, nodes, pty, homedir } = window.api
  const dirs = ['项目 A', 'Project B'].map(dir => homedir + '/' + dir)
  const engines = ['claude', 'codex']
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const sample = async (cycle, phase) => {
    await pause(180)
    document.title = 'TitoraTest:STEP sample ' + cycle + ' ' + phase
    await pause(850)
  }
  const reload = state => {
    sessionStorage.setItem('projects', JSON.stringify(state))
    location.reload()
    return 'reloading'
  }
  const state = JSON.parse(sessionStorage.getItem('projects'))
  if (!state) {
    await success(network.save(profile), 'save')
    await success(nodes.resume(), 'connect')
    const sessions = []
    for (const [i, cwd] of dirs.entries()) {
      const shell = await pty.create({ cwd })
      assert(shell.id && shell.environmentKey === 'proxy:jp', 'project shell')
      pty.write(shell.id, 'proof=$((237*' + (i + 1) + '))\r')
      sessions.push({ shell: shell.id, chat: await chat.create(cwd, engines[i]) })
    }
    return reload({ sessions, round: 0, start: Date.now() })
  }

  const { sessions } = state
  const tabs = () => document.querySelectorAll('[data-testid="terminal-tab"]')
  const rows = () => document.querySelectorAll('[data-testid="terminal-viewport"]')
  await waitFor(() => tabs().length === 2 && rows().length === 2, 'both terminals')
  const turns = new Map()
  const text = new Map()
  const off = chat.onEnd(event => turns.set(event.requestId, event))
  const stop = chat.onStream(({ requestId, event }) => text.set(requestId, (text.get(requestId) || '') + event.delta))
  const send = async (session, n, blocked = false) => {
    const { requestId } = await chat.send(session.id, 'project-' + session.engine + '-' + n)
    await waitFor(() => turns.has(requestId), session.engine + ' turn ' + n)
    const result = turns.get(requestId)
    turns.delete(requestId)
    const streamed = text.get(requestId)
    text.delete(requestId)
    if (blocked) return assert(!result.ok && !streamed && result.error === 'network_unavailable', 'blocked chat')
    assert(result.ok, session.engine + ' ' + result.error)
    const answer = 'reply-' + session.engine + '-' + n + '-结束🌱'
    assert(streamed === answer, session.engine + ' stream ' + n)
    const { events } = await chat.loadHistory(session.id)
    assert(events.at(-1)?.delta === answer, session.engine + ' context ' + n)
  }
  const routing = async n => {
    if (n === 3 || n === 4) {
      let status = await network.state()
      const version = status.version
      const release = network.onChange(s => { status = s })
      try {
        document.title = 'TitoraTest:CRASH ' + n
        if (n === 3) {
          await waitFor(() => status.version > version && status.phase === 'on', 'auto recovery')
        } else {
          await waitFor(() => status.phase === 'error', 'restart limit')
          assert(!(await pty.create({ cwd: dirs[0] })).id, 'reject new shell')
          await send(sessions[0].chat, n, true)
          await success(nodes.resume(), 'manual recovery')
        }
      } finally { release() }
    }
    // A deliberate route change starts a new monitoring generation. Crash
    // the recovered core again before issuing the next switch.
    const index = n === 3 ? 0 : n % 2
    if (n !== 3) await success(nodes.select(choice(index)), 'switch route')
    if (n % 5 === 0) assert(!(await nodes.select(choice(3))).success, 'reject 502')
    assert(await ip() === '198.51.100.' + (index + 1), 'verified exit')
    return index + 1
  }
  let recorded = 0
  const terminals = async (n, exit) => {
    for (const { shell } of sessions) {
      pty.write(shell, "awk 'BEGIN {for(i=0;i<3000;i++) print \"日志🌱\",i}'; " +
        'echo "$proof-$((4000+' + n + '))-$(/usr/bin/curl -qfsS --max-time 3 http://exit.test/ip)"\r')
    }
    for (const [i, { shell }] of sessions.entries()) {
      const marker = (237 * (i + 1)) + '-' + (4000 + n) + '-198.51.100.' + exit
      tabs()[i].click()
      // A hidden macOS window suspends xterm display and buffers the tail
      // in Rust. Verify the same unique output in its live recording then.
      const painted = () => rows()[i]?.querySelector('.xterm-rows')?.textContent.includes(marker)
      await waitFor(() => document.hidden || painted(), 'route and shell ' + i + ' round ' + n)
      if (!painted()) {
        const end = Date.now() + 12000
        while (!(await window.api.session.search(marker)).length) {
          assert(Date.now() < end, 'missing background output')
          await pause(150)
        }
        recorded++
      }
      assert(await pty.cwd(shell) === dirs[i], 'project directory')
    }
  }
  do {
    const n = ++state.round
    const exit = await routing(n)
    await Promise.all([terminals(n, exit), ...sessions.map(s => send(s.chat, n))])
    const list = await chat.list()
    for (const [i, session] of sessions.entries()) {
      const item = list.find(c => c.id === session.chat.id)
      const token = item?.claudeSessionId || item?.codexThreadId
      assert(item?.cwd === dirs[i] && item.messageCount === n * 2 && token, 'metadata')
      session.token ??= token
      assert(session.token === token, 'changed CLI session')
    }
    await sample(n, 'on')
    if (n === 2) return reload(state)
  } while (state.round < 5 || Date.now() - state.start < window.testSoakSeconds * 1000)

  for (const { chat: session } of sessions) {
    let before
    let n = state.round
    do {
      const page = await chat.loadHistory(session.id, before)
      assert(page.events.length > 0 && page.events.length <= 100, 'bounded page')
      for (let k = page.events.length - 1; k > 0; k -= 2) {
        assert(page.events[k].delta === 'reply-' + session.engine + '-' + n + '-结束🌱' &&
          page.events[k - 1].text === 'project-' + session.engine + '-' + n, 'turn ordering')
        n--
      }
      before = page.before
    } while (before != null && n > 0)
    assert(n === 0 && before == null, 'full history')
    await chat.delete(session.id)
  }
  document.title = 'TitoraTest:STEP recorded markers ' + recorded
  stop()
  off()
  for (let i = sessions.length; i > 0; i--) {
    const close = tabs()[i - 1].querySelector('.terminal-tab-close')
    close.click()
    await waitFor(() => close.dataset.pending === 'true', 'close confirmation')
    close.click()
    await waitFor(() => tabs().length === i - 1 && rows().length === i - 1, 'release xterm')
  }
  await success(network.stop(), 'stop')
  assert(!(await pty.sessions()).length && !(await chat.list()).length, 'workspace cleanup')
  await sample(1, 'off')
  await pause(10000)
  await sample(2, 'off')
}
