// Runs only inside the isolated debug WebView. Chat is wired to engine.sh,
// while the two interactive launch buttons use the installed CLI --version.
window.checkWorkflows = async (waitFor) => {
  const { session, chat, pty } = window.api
  const one = selector => document.querySelector(selector)
  const click = async selector => {
    await waitFor(() => one(selector), selector)
    one(selector).click()
  }

  const records = await session.list()
  const hits = await session.search('中文🌱')
  const hit = records.find(record => hits.some(row => row.id === record.id))
  if (!hit) throw Error('Recorded terminal output not found')
  const first = await session.page(hit.id, 0)
  if (!first || first.bytes.length > 65536 || first.end <= first.bytes.length) throw Error('History page')
  await click('[data-testid="show-history"]')
  await click('[data-session-id="' + hit.id + '"]')
  await waitFor(() => [...document.querySelectorAll('.xterm-rows')].some(el =>
    el.offsetHeight && el.textContent.includes(String(7351 * 29))), 'read-only replay')
  await click('[data-testid="show-history"]')
  await session.delete(hit.id)
  if (await session.page(hit.id, 0)) throw Error('Deleted session retained')

  await click('[data-testid="toggle-chat"]')
  await click('[data-testid="new-chat"]')
  await click('[data-testid="create-claude"]')
  await waitFor(() => one('textarea[placeholder="Message…"]'), 'chat input')
  const editor = one('textarea[placeholder="Message…"]')
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(editor, 'first')
  editor.dispatchEvent(new Event('input', { bubbles: true }))
  await click('[data-testid="chat-send"]')
  await waitFor(() => document.body.textContent.includes('Claude 测试') && !one('[data-testid="chat-cancel"]'), 'Claude stream')
  await click('[data-testid="close-chat"]')
  const [claude] = await chat.list()
  if (claude?.messageCount !== 2 || claude.cwd !== window.testProject + '/src') throw Error('Chat metadata')

  const turn = async (id, text, cancel = false) => {
    const done = new Map()
    const off = chat.onEnd(event => done.set(event.requestId, event))
    try {
      const { requestId } = await chat.send(id, text)
      if (cancel) {
        await new Promise(resolve => setTimeout(resolve, 150))
        await chat.cancel(id)
      }
      await waitFor(() => done.has(requestId), 'chat end')
      return done.get(requestId)
    } finally { off() }
  }
  const codex = await chat.create(window.testProject, 'codex')
  const turns = await Promise.all([turn(claude.id, 'second'), turn(codex.id, 'first')])
  if (turns.some(item => !item.ok)) throw Error('Concurrent CLI turns')
  if ((await turn(codex.id, 'stall', true)).error !== 'cancelled') throw Error('Cancel stalled child')
  if ((await turn(codex.id, 'oversize')).error !== 'output_too_large') throw Error('Oversized JSONL')
  if ((await turn(codex.id, 'fail')).ok) throw Error('Non-zero CLI exit')
  if (!(await turn(codex.id, 'second')).ok) throw Error('Resume after failure')
  const history = await chat.loadHistory(codex.id)
  if (history.events.length !== 4 || history.events[3].delta !== 'Codex 测试') throw Error('Chat replay')
  await chat.rename(codex.id, 'Renamed')
  if (!(await chat.list()).some(row => row.title === 'Renamed')) throw Error('Chat rename')
  await chat.delete(codex.id)
  if ((await chat.list()).length !== 1 || !await window.api.fs.isDirectory(window.testProject)) throw Error('Unsafe delete')
  if (window.api.cliVersions) {
    await click('[data-testid="open-settings"]')
    if (window.api.system) {
      await click('[data-testid="settings-desktop"]')
      const button = '[data-testid="menu-toggle"]'
      await waitFor(() => one('[data-testid="startup-state"]')?.textContent.includes('Applications'), 'isolated login item')
      for (const expected of ['false', 'true']) {
        await click(button)
        await waitFor(() => one(button)?.getAttribute('aria-checked') === expected &&
          localStorage.getItem('titora-menu-bar') === (expected === 'true' ? 'on' : 'off'), 'native menu toggle')
      }
    }
    if (window.api.updates) {
      await click('[data-testid="settings-about"]')
      await waitFor(() => one('[data-testid="app-version"]')?.textContent.includes('arm64'), 'local version')
      const local = await window.api.updates.run(crypto.randomUUID(), { kind: 'inspect' }, () => {})
      if (local.channel !== 'preview' || local.catalog || local.cached.length) throw Error('Unexpected release inventory')
    }
    await click('[data-testid="settings-cli"]')
    for (const engine of ['claude', 'codex']) {
      const container = '[data-testid="versions-' + engine + '"]'
      await waitFor(() => one(container + ' select'), engine + ' version inventory')
      const select = one(container + ' select')
      select.value = 'custom'
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await waitFor(() => one(container + ' input'), 'custom version')
      if (!one(container + ' .primary').disabled) throw Error('Empty version accepted')
      const request = crypto.randomUUID()
      const code = await window.api.cliVersions.change(request, engine,
        { kind: 'activate', version: '../bad' }, () => {}).then(() => '', String)
      if (code !== 'invalid_version') throw Error('Unsafe CLI version accepted')
      const info = await window.api.cliVersions.list(engine)
      if (!info.system || info.current || info.installed.length) throw Error('Unexpected managed release')
    }
    await click('.settings-close')
  }
  for (const engine of ['claude', 'codex']) {
    const info = await window.api.cli.getInfo(engine)
    if (!info.installed || !info.version) throw Error('CLI probe ' + engine)
    await click('[data-testid="launch-' + engine + '"]')
    await waitFor(() => one('.terminal-notice'), engine + ' exit')
    const launched = (await pty.sessions()).find(s => s.engine === engine && s.exited)
    if (launched?.cli?.source !== 'local' || launched.cli.path !== info.path) throw Error('Engine launch origin')
    const badge = one('[data-testid="terminal-tab"][aria-current="true"] [data-source="local"]')
    if (!badge?.title.includes(info.path)) throw Error('CLI tab lost executable path')
    document.querySelector('[data-testid="terminal-tab"]').click()
    await waitFor(() => !one('.terminal-notice'), 'back to shell')
  }
}
