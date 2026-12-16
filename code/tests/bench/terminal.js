// Shared by the WebView test flows. Keep the original next-frame
// observations and record DOM changes separately from the frame that observes them.
window.sampleTerminalLatency = async () => {
  const tabs = document.querySelectorAll('[data-testid=terminal-tab]')
  const sessions = await window.api.pty.sessions()
  const frame = () => new Promise(resolve => requestAnimationFrame(() => resolve(performance.now())))
  const samples = { frame: [], selectedDOM: [], selectedFrame: [], echoDOM: [], echoFrame: [] }
  let previous = await frame()
  for (let i = 0; i < 30; i++) {
    const now = await frame()
    samples.frame.push(now - previous)
    previous = now
  }
  for (let i = 0; i < 32; i++) {
    const k = i % 2
    let selected, echoed
    const selection = new MutationObserver(() => {
      if (tabs[k].getAttribute('aria-current') === 'true') selected ??= performance.now()
    })
    selection.observe(tabs[k], { attributes: true, attributeFilter: ['aria-current'] })
    const start = performance.now()
    tabs[k].click()
    do {
      await frame()
      if (performance.now() - start > 2000) throw Error('Tab selection timeout')
    } while (tabs[k].getAttribute('aria-current') !== 'true')
    const write = performance.now()
    selection.disconnect()
    const rows = [...document.querySelectorAll('.xterm-rows')].find(el => el.offsetHeight)
    if (!rows) throw Error('No visible terminal')
    const result = String(2345678 + i)
    const output = new MutationObserver(() => {
      if (rows.textContent.includes(result)) echoed ??= performance.now()
    })
    output.observe(rows, { subtree: true, childList: true, characterData: true })
    window.api.pty.write(sessions[k].id, 'echo $((2345678+' + i + '))\r')
    while (!rows.textContent.includes(result)) {
      if (performance.now() - write > 2500) throw Error('Echo timeout')
      await frame()
    }
    const shown = performance.now()
    output.disconnect()
    if (i < 2) continue
    if (selected == null || echoed == null) throw Error('Missing DOM measurement')
    samples.selectedDOM.push(selected - start)
    samples.selectedFrame.push(write - start)
    samples.echoDOM.push(echoed - write)
    samples.echoFrame.push(shown - write)
  }
  const percentile = (a, q) => +a.sort((x, y) => x - y)[Math.ceil(a.length * q) - 1].toFixed(1)
  return Object.fromEntries(Object.entries(samples).map(([key, a]) => [
    key, { p50: percentile(a, .5), p95: percentile(a, .95) },
  ]))
}
