// Test-only P21 control. Replay the 32 ms gate for the full-screen
// parser requests in the paced and burst probes. No global prototype edits.
export function limitRefresh(term, active) {
  const core = term._core
  const refresh = core.refresh.bind(core)
  let bulk = false
  let deadline = 0
  let timer
  function cancel() {
    clearTimeout(timer)
    timer = undefined
  }
  function paint() {
    timer = undefined
    deadline = performance.now() + 32
    refresh(0, term.rows - 1)
  }
  function flush() {
    bulk = false
    deadline = 0
    if (timer === undefined) return
    cancel()
    refresh(0, term.rows - 1)
  }
  core.refresh = (start, end) => {
    if (!bulk || start !== 0 || end !== term.rows - 1 || document.hidden ||
        term.options.screenReaderMode || term.modes.synchronizedOutputMode ||
        term.hasSelection() || term.buffer.active.type !== 'normal' ||
        term.buffer.active.viewportY !== term.buffer.active.baseY) {
      flush()
      refresh(start, end)
      return
    }
    const remaining = deadline - performance.now()
    if (remaining <= 0) {
      cancel()
      paint()
    } else {
      timer ??= setTimeout(paint, remaining)
    }
  }
  const parsed = term.onWriteParsed(() => { bulk = false })
  const input = term.onData(flush)
  return {
    flush,
    beforeWrite(units) { bulk = active() && units >= 1024 },
    dispose() {
      cancel()
      parsed.dispose()
      input.dispose()
      delete core.refresh
    },
  }
}
