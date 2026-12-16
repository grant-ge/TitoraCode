import { describe, expect, it } from 'vitest'
import { viewportReport } from '../bench/viewport-report.cjs'

const options = { mode: 'switch', rounds: 20, interval: 350, idleSeconds: 10 }
function fixture() {
  const phases = ['start', ...Array.from({ length: 20 }, (_, i) => String(i + 1)),
    'idle-5', 'idle-10', 'closed', 'closed-5', 'settled', 'gc']
  return phases.map((phase, i) => ({
    phase, at: Math.min(i, 20) * 350 + Math.max(i - 20, 0) * 5000,
    frames: Math.min(i, 20) * 2, acks: Math.min(i, 20) * 2,
    renderers: i < 23 ? 8 : 0, nodes: i < 23 ? 600 : 5, alive: i < 26 ? 8 : 0,
    bufferLines: i === 0 ? 272 : i < 23 ? 2262 : 0, hostCPU: i, webCPU: i * 2,
    web: 80000 + i, total: 150000 + i, host: 27000, gpu: 27000, net: 6000,
    fds: 16, processes: 5,
  }))
}

describe('headless viewport report', () => {
  it('distinguishes active trend, idle with tabs, natural teardown and diagnostic GC', () => {
    const rows = fixture()
    rows[26].web = 45000
    const { summary, alerts } = viewportReport(rows, options)
    expect(summary.web).toEqual({
      first: 80006, end: 80018, delta: 12, max: 80020,
      quarters: [80003, 80008, 80013, 80018],
      idle: 80022, closed: 80023, settled: 80025, gc: 45000,
    })
    expect(summary.alive).toEqual({ closed: 8, settled: 8, gc: 0 })
    expect(summary.bufferLines).toBe(2262)
    expect(alerts).toEqual([])
  })

  it('keeps load and natural idle alerts even if GC returns all memory', () => {
    const rows = fixture()
    for (const row of rows.slice(16, 21)) row.web += 32769
    rows[22].total += 32769
    rows[25].fds += 9
    rows[26].total = 90000
    expect(viewportReport(rows, options).alerts).toEqual(['switch.web', 'switch.idle-10.total', 'switch.settled.fds'])
  })

  it('accepts the original five-second teardown without idle or forced GC', () => {
    const rows = fixture()
    const short = [...rows.slice(0, 21), rows[23], rows[25]]
    const { summary, alerts } = viewportReport(short, { ...options, idleSeconds: 0 })
    expect(alerts).toEqual([])
    expect(summary.web.settled).toBe(80025)
    expect(summary.web.gc).toBeUndefined()
  })

  it('accepts parser-only runs without a mounted terminal', () => {
    const rows = fixture().map(row => ({ ...row, renderers: 0 }))
    expect(viewportReport(rows, { ...options, mode: 'parser' }).alerts).toEqual([])
  })

  it.each(['incomplete', 'reordered', 'short', 'frames', 'ack', 'buffer', 'renderer', 'metric', 'alive', 'time'])(
    'rejects invalid observations (%s)', fault => {
      const rows = fixture()
      if (fault === 'incomplete') rows.pop()
      if (fault === 'reordered') rows[24].phase = 'idle-5'
      if (fault === 'short') rows[25].at -= 1000
      if (fault === 'frames') rows[21].frames++
      if (fault === 'ack') rows[8].acks++
      if (fault === 'buffer') rows[12].bufferLines++
      if (fault === 'renderer') rows[23].renderers = 1
      if (fault === 'metric') rows[21].web = NaN
      if (fault === 'alive') rows[25].alive = 9
      if (fault === 'time') rows[19].at = rows[18].at
      expect(() => viewportReport(rows, options)).toThrow()
    })
})
