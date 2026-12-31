// Runs inside the actual debug WKWebView, with a private website data store.
;(async () => {
  if (window.top !== window || (location.protocol !== 'tauri:' && !['http://tauri.localhost', 'https://tauri.localhost'].includes(location.origin))) return
  const finish = result => { document.title = 'TitoraTest:' + result }
  const waitFor = async (test, description) => {
    const deadline = performance.now() + 12000
    while (!test()) {
      if (performance.now() > deadline) throw Error('Waiting for ' + description)
      await new Promise(resolve => setTimeout(resolve, 25))
    }
  }
  window.addEventListener('error', e => finish('FAIL ' + e.message))
  window.addEventListener('unhandledrejection', e => finish('FAIL ' + e.reason))
  try {
    if (window.testLoad === 'crash') {
      // Exercise the real React bootstrap on each WebContent replacement.
      // The native session list must suffice even when accessing storage throws.
      Object.defineProperty(window, 'sessionStorage', {
        get() { throw new DOMException('Test storage denied', 'SecurityError') },
      })
    }
    await waitFor(() => document.querySelector('[data-testid="workspace"]'), 'React workspace')
    if (window.testLoad) {
      await window.benchWorkspace(window.testProject, window.testLoad, step => finish(step === 'done' ? 'PASS load' : 'STEP load ' + step))
      return
    }
    if (window.api.system) {
      const banner = document.querySelector('[data-testid="workspace-recovery"]')
      if (sessionStorage.getItem('test-pty') || sessionStorage.getItem('projects')) {
        if (banner) throw Error('Dismissed recovery notice returned')
      } else {
        if (!banner) throw Error('Missing recovery notice')
        banner.querySelector('button:last-child').click()
        await waitFor(() => !document.querySelector('[data-testid="workspace-recovery"]'), 'acknowledge interruption')
      }
    }
    if (window.testNetworkOnly && window.testSubscription) {
      if (await window.checkNetwork(waitFor) === 'reloading') return
      finish(window.testProjects ? 'PASS concurrent projects' : 'PASS isolated network')
      return
    }
    const { pty, fs } = window.api
    const screen = () => document.querySelector('.xterm-rows')?.textContent || ''
    const id = sessionStorage.getItem('test-pty')
    if (!id) {
      document.querySelector('[data-testid="open-settings"]').click()
      await waitFor(() => document.querySelector('.settings-close'), 'settings')
      document.querySelector('.settings-close').click()
      const folder = await fs.directoryPage('test', window.testProject)
      const manifest = folder.entries.find(entry => entry.name === 'Cargo.toml')
      const preview = await fs.preview(manifest.path)
      if (!preview.text?.includes('titora-desktop')) throw Error('Project preview')
      const first = await pty.create({ cwd: window.testProject })
      const second = await pty.create({ cwd: window.testProject })
      if (!first.id || !second.id) throw Error(first.error || second.error)
      finish('STEP created two shells')
      sessionStorage.setItem('test-pty', first.id)
      location.reload()
      return
    }
    await waitFor(() => document.querySelectorAll('[data-testid="terminal-tab"]').length === 2, 'two tabs')
    document.querySelector('[data-testid="terminal-tab"]').click()
    await waitFor(() => document.querySelector('.xterm-rows'), 'xterm')
    if (!sessionStorage.getItem('test-replay')) {
      finish('STEP checking terminal output ' + document.visibilityState)
      pty.write(id, "awk 'BEGIN {for(i=0;i<40000;i++) print i; print 7319*29}'\r")
      await waitFor(() => screen().includes(String(7319 * 29)), '40000 lines')
      sessionStorage.setItem('test-replay', '1')
      location.reload()
      return
    }
    finish('STEP checking replay ' + document.visibilityState)
    await waitFor(() => screen().includes(String(7319 * 29)), 'replayed output')
    pty.write(id, "echo '中文🌱' $((7320*29))\r")
    await waitFor(() => screen().includes('中文🌱 ' + (7320 * 29)), 'Unicode after reload')
    const sessions = await pty.sessions()
    if (sessions.length !== 2 || sessions[0].id !== id) throw Error('Session identity changed')
    for (const engine of ['claude', 'codex']) {
      pty.write(id, 'if command -v ' + engine + ' >/dev/null; then ' + engine +
        " --version && echo " + engine + "-$((601*97)); else echo missing-$((601*97)); fi\r")
      await waitFor(() => screen().includes(engine + '-' + (601 * 97)) || screen().includes('missing-' + (601 * 97)), engine)
      if (screen().includes('missing-' + (601 * 97))) throw Error(engine + ' is not installed')
    }
    finish('STEP checking alternate screen ' + document.visibilityState)
    // Drive an inactive terminal through a binary frame, a color change and
    // the alternate screen. Neither result may be satisfied by command echo.
    const tabs = document.querySelectorAll('[data-testid="terminal-tab"]')
    const secondPane = () => document.querySelectorAll('[data-testid="terminal-viewport"]')[1]
    const secondary = () => secondPane()?.querySelector('.xterm-rows')?.textContent || ''
    const secondId = sessions[1].id
    pty.write(secondId, "awk 'BEGIN {for(i=0;i<3000;i++) print \"中文🌱\"; print \"saved-\" (7367*31)}'; printf '\\033[?1049h\\033[31mALT-%s\\033[0m\\r\\n' $((7368*31))\r")
    await new Promise(resolve => setTimeout(resolve, 250))
    if (secondPane()?.querySelector('.xterm-rows')) throw Error('Unselected CSI renderer opened early')
    tabs[1].click()
    await waitFor(() => secondary().includes('ALT-' + (7368 * 31)), 'alternate screen')
    pty.write(secondId, "printf '\\033[?1049l'\r")
    await waitFor(() => secondary().includes('saved-' + (7367 * 31)) &&
      secondary().includes('中文🌱') && !secondary().includes('ALT-' + (7368 * 31)), 'restored normal buffer')
    tabs[0].click()
    finish('STEP sampling terminal frames')
    const timings = await Promise.race([
      window.sampleTerminalLatency(),
      new Promise((_, reject) => setTimeout(() => reject(Error('WebView frame sample stalled, visibility ' + document.visibilityState)), 15000)),
    ])
    finish('STEP testing files and hidden window')
    document.querySelector('[data-testid="terminal-tab"]').click()
    const icon = await fs.preview(window.testProject + '/../resources/icon-128.png')
    if (icon.kind !== 'image' || icon.bytes[0] !== 137 || icon.mime !== 'image/png') throw Error('PNG preview')
    const transfer = new DataTransfer()
    transfer.items.add(new File([icon.bytes], 'sample.png', { type: icon.mime }))
    const paste = new Event('paste', { bubbles: true, cancelable: true })
    Object.defineProperty(paste, 'clipboardData', { value: transfer })
    pty.write(id, 'test -r ')
    document.querySelector('.xterm-helper-textarea').dispatchEvent(paste)
    await waitFor(() => document.querySelector('[data-testid="insert-image"]'), 'paste preview')
    document.querySelector('[data-testid="insert-image"]').click()
    await waitFor(() => !document.querySelector('[data-testid="insert-image"]') || document.querySelector('[role="alert"]'), 'insert image')
    if (document.querySelector('[data-testid="insert-image"]')) throw Error('Could not save PNG')
    pty.write(id, ' && echo $((6257*17))\r')
    await waitFor(() => screen().includes(String(6257 * 17)), 'readable pasted image')
    pty.write(id, 'cd src && echo $((7351*29))\r')
    await waitFor(() => screen().includes(String(7351 * 29)), 'cd')
    const current = window.testProject + '/src'
    if (await pty.cwd(id) !== current) throw Error('Shell cwd after cd')
    const firstTab = document.querySelector('[data-testid="terminal-tab"]')
    firstTab.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
    await waitFor(() => document.querySelector('[data-testid="tab-menu-new-here"]'), 'new here menu')
    document.querySelector('[data-testid="tab-menu-new-here"]').click()
    await waitFor(() => document.querySelectorAll('[data-testid="terminal-tab"]').length === 3, 'new shell here')
    const third = (await pty.sessions()).find(session => session.cwd === current)
    if (!third) throw Error('New shell cwd')
    if (window.api.platform === 'darwin') {
      finish('HIDE ' + third.id)
      await waitFor(() => document.querySelectorAll('.xterm-rows')[2]?.textContent.includes(String(9771 * 53)), 'background output')
      await waitFor(() => document.querySelector('.terminal-notice'), 'background exit')
    }
    firstTab.click()
    await waitFor(() => !document.querySelector('.terminal-notice'), 'live tab')
    finish('STEP testing Chat')
    await window.checkWorkflows(waitFor)
    pty.write(id, 'exit 0\r')
    await waitFor(() => document.querySelector('.terminal-notice'), 'shell exit')
    await pty.killAll()
    if ((await pty.sessions()).length !== 0) throw Error('Session cleanup')
    for (let i = 0; i < 50; i++) {
      const shell = await pty.create({ cwd: window.testProject })
      if (!shell.id) throw Error(shell.error || 'Shell churn')
      pty.kill(shell.id)
      if ((await pty.sessions()).length) throw Error('Shell retained after close')
    }
    if (window.testSubscription) {
      finish('STEP testing network')
      await window.checkNetwork(waitFor)
    }
    finish('PASS ' + JSON.stringify(timings))
  } catch (error) {
    finish('FAIL ' + error)
  }
})()
