// Runs in the isolated Tauri test window.
window.benchWorkspace = async (cwd, mode, step, reload = () => location.reload()) => {
  const { pty } = window.api
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const wait = async (ready, message) => {
    const end = performance.now() + 15000
    while (!ready()) {
      if (performance.now() > end) throw Error(message)
      await pause(30)
    }
  }
  const rows = () => [...document.querySelectorAll('[data-testid="terminal-viewport"]')]
  const tabs = () => [...document.querySelectorAll('[data-testid="terminal-tab"]')]
  const sessions = await pty.sessions()
  const create = async () => {
    const shell = await pty.create({ cwd })
    if (!shell.id) throw Error(shell.error || 'Missing PTY')
    return shell
  }
  if (mode === 'background') {
    if (!sessions.length) {
      if (sessionStorage.getItem('background-ready')) throw Error('Shells disappeared')
      await create()
      await create()
      sessionStorage.setItem('background-ready', '1')
      reload()
      return
    }
    if (sessions.length !== 2 || sessions.some(s => s.exited)) throw Error('Invalid background setup')
    await wait(() => tabs().length === 2 && rows().length === 2, 'Missing restored tabs')
    const visible = (i, marker) => !document.hidden && rows()[i]?.offsetHeight &&
      rows()[i].querySelector('.xterm-rows')?.textContent.includes(marker)
    const [live, job] = sessions
    tabs()[0].click()
    pty.write(live.id, 'proof=$((7357*41)); echo before-$proof\r')
    await wait(() => visible(0, 'before-' + 7357 * 41), 'Initial shell')
    const latency = await window.sampleTerminalLatency()
    tabs()[1].click()
    pty.write(job.id, 'echo ready-$((7358*41))\r')
    await wait(() => visible(1, 'ready-' + 7358 * 41), 'Background shell')
    step('ready')
    await pause(300)
    // Rust drives this job after native close and only posts the workspace
    // reopen notification once the second shell has exited while hidden.
    document.title = 'TitoraTest:HIDE ' + job.id
    await wait(() => visible(1, String(9771 * 53)), 'Hidden job tail')
    await wait(() => document.querySelector('.terminal-notice:not([data-testid="workspace-recovery"])'), 'Exit banner')
    const restored = await pty.sessions()
    if (restored.length !== 2 || restored[0].id !== live.id || restored[0].exited ||
      restored[1].id !== job.id || !restored[1].exited) throw Error('Restored session mismatch')
    tabs()[0].click()
    pty.write(live.id, "trap '' HUP; echo restored-$proof\r")
    await wait(() => visible(0, 'restored-' + 7357 * 41), 'Shell state after reopen')
    step('restored')
    await pause(300)
    // A shell ignoring SIGHUP spends the PTY grace period shutting down.
    // Check whether an independent IPC can complete during that interval.
    const start = performance.now()
    let elapsed
    const stopped = pty.killAll().then(() => { elapsed = performance.now() - start })
    await pause(25)
    const check = performance.now()
    const remaining = await pty.sessions()
    latency.close = { sessionQueryMs: performance.now() - check, pending: elapsed == null }
    await stopped
    latency.close.totalMs = elapsed
    if (!latency.close.pending) throw Error('Session query did not complete during child shutdown')
    if (remaining.length || (await pty.sessions()).length) throw Error('Leaked background session')
    await pause(750)
    step('released')
    await pause(300)
    document.title = 'TitoraTest:STEP latency ' + JSON.stringify(latency)
    await pause(300)
    step('done')
    return
  }
  if (mode === 'crash') {
    if (!sessions.length) {
      await create()
      reload()
      return
    }
    if (sessions.length !== 1 || sessions[0].exited) throw Error('Session was not preserved')
    await wait(() => rows().length === 1, 'Missing restored terminal')
    const id = sessions[0].id
    const screen = () => rows()[0].textContent
    pty.write(id, 'echo round-$((turn+5000))\r')
    await wait(() => /round-500[012]/.test(screen()), 'Shell not responding')
    const n = Number(screen().match(/round-500([012])/)[1])
    if (n && !screen().includes('restore-' + n)) throw Error('Missing replay')
    // Shell variables are process-local. A replacement shell cannot pass this test.
    const command = n ? 'echo alive-$proof-' + n : 'proof=$((543*71)); echo alive-$proof-0'
    pty.write(id, command + '\r')
    await wait(() => screen().includes('alive-' + (543 * 71) + '-' + n), 'Shell state lost')
    if (n === 2) return step('done')
    pty.write(id, "turn=" + (n + 1) + "; awk 'BEGIN {for(i=0;i<30000;i++) print i; print \"restore-\" " + (n + 1) + "}'\r")
    await wait(() => screen().includes('restore-' + (n + 1)), 'Missing output before termination')
    step('terminate ' + n)
    return
  }

  const count = 6
  const checkpoint = async label => {
    await pause(1000)
    await step(label + ' start')
    await pause(4000)
    await step(label + ' end')
    await pause(300)
  }
  if (!sessions.length) {
    if (sessionStorage.getItem('load-complete')) {
      await checkpoint('released')
      if (mode === 'repeat' && !sessionStorage.getItem('second-load')) {
        sessionStorage.setItem('second-load', '1')
        sessionStorage.removeItem('load-complete')
        await step('repeat')
        await pause(300)
        reload()
        return
      }
      // Distinguish immediate handle cleanup from later engine garbage collection.
      await pause(15000)
      await checkpoint('settled')
      return step('done')
    }
    await checkpoint('empty')
    for (let i = 0; i < count; i++) await create()
    reload()
    return
  }
  if (sessions.length !== count) throw Error('Incomplete shell set')
  await wait(() => rows().length === count, 'Not all tabs mounted')
  await checkpoint('idle')
  const originalAck = pty.consumed
  let acknowledgements = 0
  let units = 0
  pty.consumed = (id, token, count) => {
    acknowledgements++
    units += count
    originalAck(id, token, count)
  }
  for (let round = 1; round <= 10; round++) {
    const base = 7130100 + 100 * round
    for (const [i, s] of sessions.entries()) {
      pty.write(s.id, "awk 'BEGIN {for(i=0;i<30000;i++) print i; print \"done-\" (" + base + "+" + (i + 1) + ")}'\r")
    }
    for (let i = 0; i < count; i++) {
      const marker = 'done-' + (base + i + 1)
      const view = rows()[i]
      tabs()[i].click()
      const visible = () => view.offsetHeight > 0 && view.querySelector('.xterm-rows')?.textContent.includes(marker)
      try {
        await wait(visible, 'Waiting for ' + marker)
      } catch (error) {
        throw Error(error.message + ' active=' + view.offsetHeight + ' last=' +
          view.textContent.match(/done-\d+/g)?.at(-1) + ' visible=' + visible() +
          ' tabs=' + JSON.stringify(rows().map(row => [row.offsetHeight, row.textContent.length,
            row.textContent.match(/done-\d+/g)?.at(-1)])))
      }
    }
    // The strings "0\r\n" through "29999\r\n" total 198890 UTF-16 units.
    await wait(() => units >= count * round * 198890, 'Missing parser acknowledgement')
    await step('round ' + round + ' ' + acknowledgements + ' ' + units)
    await pause(250)
  }
  pty.consumed = originalAck
  await checkpoint('loaded')
  await pty.killAll()
  if ((await pty.sessions()).length) throw Error('Shell retained after close')
  sessionStorage.setItem('load-complete', '1')
  reload()
}
