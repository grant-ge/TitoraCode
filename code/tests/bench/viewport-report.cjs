const assert = require('node:assert/strict')
const { report, limits } = require('./render-report.cjs')

function median(rows, key) {
  const values = rows.map(row => row[key]).sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
}

// The natural observation windows are shared with the real PTY test. The
// additional diagnostic GC must never influence those acceptance thresholds.
function viewportReport(samples, options) {
  const { mode, rounds, idleSeconds } = options
  const natural = idleSeconds ? samples.slice(0, -1) : samples
  const { summary, alerts } = report(natural, options)
  const closeIndex = natural.findIndex(row => row.phase === 'closed')
  const closed = natural[closeIndex]
  const settled = natural.at(-1)
  const gc = samples.at(-1)
  if (idleSeconds) {
    assert.ok(gc.phase === 'gc' && Number.isFinite(gc.at) && gc.at > settled.at, 'Invalid GC observation')
    for (const key of [...Object.keys(limits), 'nodes']) {
      assert.ok(Number.isFinite(gc[key]) && gc[key] > 0, 'Invalid ' + key)
    }
    assert.ok(gc.nodes < samples[0].nodes, 'Terminal DOM retained')
  }
  for (const [i, sample] of samples.entries()) {
    const frames = Math.min(i, rounds) * 2
    assert.ok(sample.frames === frames && sample.acks === frames, 'Wrong frame or ACK count')
    assert.equal(sample.renderers, mode === 'parser' || i >= closeIndex ? 0 : 8, 'Unexpected renderer count')
    if (i < closeIndex) {
      assert.ok(Number.isInteger(sample.bufferLines) && sample.bufferLines > 0, 'Missing buffer')
      if (i) assert.equal(sample.bufferLines, samples[1].bufferLines, 'Scrollback changed')
    } else {
      assert.ok(Number.isInteger(sample.alive) && sample.alive >= 0 && sample.alive <= 8, 'Invalid weak reference count')
    }
  }
  if (!idleSeconds) return { summary, alerts }
  const active = samples.slice(1, rounds + 1)
  summary.bufferLines = active.at(-1).bufferLines
  summary.alive = { closed: closed.alive, settled: settled.alive, gc: gc.alive }
  for (const key of ['web', 'total']) {
    const quarters = Array.from({ length: 4 }, (_, n) => median(
      active.slice(Math.floor(rounds * n / 4), Math.floor(rounds * (n + 1) / 4)), key,
    ))
    Object.assign(summary[key], { quarters, gc: gc[key] })
  }
  return { summary, alerts }
}

module.exports = { viewportReport }
