const assert = require('node:assert/strict')

const memoryLimit = 32 * 1024 // KiB
const limits = {
  total: memoryLimit, web: memoryLimit, host: memoryLimit, gpu: memoryLimit, net: memoryLimit,
  fds: 8, processes: 2,
}

function renderPhases(rounds, idleSeconds = 0) {
  assert.ok(Number.isInteger(rounds) && rounds >= 15 && rounds <= 5000)
  assert.ok(Number.isInteger(idleSeconds) && idleSeconds >= 0 && idleSeconds <= 600 && idleSeconds % 5 === 0)
  const phases = ['start', ...Array.from({ length: rounds }, (_, i) => String(i + 1))]
  for (let i = 5; i <= idleSeconds; i += 5) phases.push('idle-' + i)
  phases.push('closed')
  for (let i = 5; i < idleSeconds; i += 5) phases.push('closed-' + i)
  phases.push('settled')
  return phases
}

function scenarioOptions(name) {
  if (name === 'small') return { mode: 'burst', refresh: 'reveal', echo: true, stage: 'small' }
  if (name === 'paced-parser' || name === 'paced-fixed') {
    return { mode: 'paced', refresh: 'reveal', echo: false, stage: name.slice(6) }
  }
  const [base, refresh = 'reveal', ...extra] = name.split('-')
  assert.ok(!extra.length && ['native', 'limit', 'selection', 'combined', 'reveal'].includes(refresh), 'Invalid refresh policy')
  assert.ok(['paced', 'burst', 'echo'].includes(base) ||
    ['ipc', 'parser', 'view', 'immediate', 'fixed', 'switch', 'pinned', 'cold'].includes(name), 'Invalid scenario')
  return { mode: base === 'immediate' || base === 'echo' ? 'burst' : base, refresh, echo: base === 'echo' }
}

function report(samples, options) {
  const { mode, rounds, idleSeconds = 0 } = options
  const scenario = scenarioOptions(mode)
  const phases = renderPhases(rounds, idleSeconds)
  assert.equal(samples.length, phases.length, 'Incomplete measurement')
  const closeIndex = phases.indexOf('closed')
  const active = samples.slice(1, rounds + 1)
  const first = samples[0]
  const last = active.at(-1)
  const settled = samples.at(-1)
  for (const [i, row] of samples.entries()) {
    assert.equal(row.phase, phases[i], 'Unexpected phase at ' + i)
    assert.ok(Number.isFinite(row.at) && (!i || row.at > samples[i - 1].at), 'Invalid clock')
    if (idleSeconds && i > rounds) {
      assert.ok(row.frames === last.frames && row.acks === last.acks, 'Unexpected idle output')
    }
    if (i >= closeIndex) assert.ok(row.nodes < first.nodes, 'Terminal DOM retained')
  }
  for (const [i, row] of active.entries()) {
    const previous = samples[i]
    assert.ok(row.frames >= previous.frames + 2 && row.acks >= row.frames, 'Missing frames or acknowledgements')
  }
  const summary = { ...options, frames: last.frames, acks: last.acks }
  if (scenario.mode === 'burst' || scenario.mode === 'paced') {
    if (scenario.mode === 'paced') {
      for (const [i, row] of active.entries()) {
        assert.equal(row.frames, (i + 1) * 16, 'Paced replay framing changed')
        assert.equal(row.acks, row.frames, 'Unbalanced paced replay')
      }
    }
    for (const row of active) {
      assert.ok([row.first, row.last, row.visible].every(Number.isSafeInteger) &&
        row.first >= 0 && row.first <= row.last && row.last <= row.visible, 'Invalid burst timing')
      if (scenario.echo) assert.ok(Number.isSafeInteger(row.echo) && Number.isSafeInteger(row.front) &&
        row.echo > 0 && row.echo <= row.front && row.front <= row.visible, 'Invalid echo timing')
    }
    const timings = ['first', 'last', 'visible', 'tail']
    if (scenario.echo) timings.push('echo', 'switchWait')
    for (const key of timings) {
      // Subtract within the same round, before computing percentiles.
      const values = active.map(row => {
        if (key === 'tail') return row.visible - row.last
        if (key === 'switchWait') return row.visible - row.front
        return row[key]
      }).sort((a, b) => a - b)
      const pick = p => values[Math.ceil(p * values.length) - 1]
      summary[key] = { p50: pick(0.5), p95: pick(0.95), max: values.at(-1) }
    }
  }
  if (['fixed', 'switch', 'cold'].includes(mode)) {
    assert.equal(last.frames, rounds * 2, 'Replay framing changed')
    // Activation can flush a completed slice before the rest of a frame.
    if (mode !== 'switch') assert.equal(last.acks, last.frames, 'Unbalanced replay')
  }
  if (mode === 'small') {
    let previous = 0
    for (const [i, row] of active.entries()) {
      const count = row.smallFrames
      assert.ok(Number.isSafeInteger(count) && count >= previous &&
        count - previous <= row.frames - samples[i].frames, 'Invalid small frame count')
      previous = count
    }
    // Kernel reads can coalesce writes. Reject runs that missed the intended load.
    assert.ok(previous >= 16 * rounds, 'Insufficient small frames')
    summary.smallFrames = previous
  }
  if (last.renders !== undefined) {
    assert.ok(last.refreshedRows >= last.renders && last.renders >= 0, 'Invalid redraw counters')
    if (!['ipc', 'parser', 'paced-parser'].includes(mode)) assert.ok(last.renders >= rounds, 'Missing xterm refresh')
    summary.renders = last.renders
    summary.refreshedRows = last.refreshedRows
  }
  if (options.compile) {
    const jobs = samples.map(s => s.compiles)
    assert.ok(jobs.every((n, i) => Number.isSafeInteger(n) && (i <= 10 ? n === 0 : n >= jobs[i - 1])),
      'Invalid compilation progress')
    assert.ok(jobs[rounds] > 0, 'No concurrent compile')
    summary.compiles = jobs[rounds]
  }
  if (first.bufferLines !== undefined) {
    const lines = active.map(row => row.bufferLines)
    assert.ok(lines.every(n => Number.isSafeInteger(n) && n > 0), 'Missing terminal buffers')
    assert.ok(samples.slice(closeIndex).every(row => row.bufferLines === 0), 'Live terminal after close')
    summary.bufferLines = { first: lines[0], max: Math.max(...lines), end: lines.at(-1) }
  }
  const median = five => five.sort((x, y) => x - y)[2]
  const alerts = []
  for (const key of [...Object.keys(limits), 'nodes']) {
    assert.ok(samples.every(row => Number.isFinite(row[key]) && row[key] > 0), 'Invalid ' + key)
    const values = active.map(row => row[key])
    const start = median(values.slice(3, 8))
    const end = median(values.slice(-5))
    const delta = end - start
    summary[key] = { first: start, end, delta, max: Math.max(...values), settled: settled[key] }
    if (key in limits && delta > limits[key]) alerts.push(mode + '.' + key)
  }
  for (const key of ['at', 'hostCPU', 'webCPU']) {
    summary[key] = last[key] - first[key]
    assert.ok(summary[key] >= 0, 'Invalid ' + key)
  }
  if (idleSeconds) {
    const idle = samples[closeIndex - 1]
    const closed = samples[closeIndex]
    assert.ok(idle.at - last.at >= idleSeconds * 1000 - 250, 'Short open idle')
    assert.ok(settled.at - closed.at >= idleSeconds * 1000 - 250, 'Short closed idle')
    for (const [key, limit] of Object.entries(limits)) {
      for (const row of [idle, settled]) {
        if (row[key] - summary[key].first > limit) alerts.push(mode + '.' + row.phase + '.' + key)
      }
    }
    for (const key of ['web', 'total']) {
      Object.assign(summary[key], { idle: idle[key], closed: closed[key] })
    }
  }
  return { summary, alerts }
}

module.exports = { report, renderPhases, limits, scenarioOptions }
