import { describe, expect, it } from 'vitest'
import { renderPhases, report, scenarioOptions } from '../bench/render-report.cjs'

const options = { mode: 'view', debug: false, rounds: 15, interval: 350 }
const fixture = () => ['start', ...Array.from({ length: 15 }, (_, i) => String(i + 1)), 'closed', 'settled']
  .map((phase, i) => ({
    phase, at: i * 350, frames: i * 4, acks: i * 4, hostCPU: i, webCPU: i * 2,
    total: 100000, web: 60000, host: 20000, gpu: 15000, net: 5000,
    processes: 7, fds: 30, nodes: i > 15 ? 90 : 200,
  }))

describe('foreground render report', () => {
  it.each(['paced', 'paced-parser', 'paced-fixed', 'paced-native', 'paced-selection', 'paced-limit', 'paced-combined'])('enforces each eight-frame pair in %s', mode => {
    const samples = fixture().map((row, i) => ({
      ...row, frames: i * 16, acks: i * 16, first: 8, last: 70, visible: 110,
    }))
    const config = { ...options, mode }
    expect(report(samples, config).summary.visible.p95).toBe(110)
    samples[4].frames--
    expect(() => report(samples, config)).toThrow('Paced replay framing changed')
    samples[4].frames++
    samples[8].acks++
    expect(() => report(samples, config)).toThrow('Unbalanced paced replay')
  })

  it('requires actual small frames despite PTY coalescing and excludes the idle window', () => {
    const samples = fixture().map((row, i) => ({
      ...row, frames: 30 * i, acks: 30 * i, smallFrames: 16 * i,
      first: 2, last: 120, echo: 15, front: 145, visible: 175,
    }))
    const config = { ...options, mode: 'small' }
    expect(scenarioOptions(config.mode)).toMatchObject({ mode: 'burst', echo: true, stage: 'small' })
    expect(report(samples, config).summary.smallFrames).toBe(240)
    samples[15].smallFrames--
    expect(() => report(samples, config)).toThrow('Insufficient small frames')
    samples[10].smallFrames = samples[9].smallFrames + 31
    expect(() => report(samples, config)).toThrow('Invalid small frame count')
  })

  it('computes tail latencies on paired samples and verifies the echo clock', () => {
    const samples = fixture().map((row, i) => ({
      ...row, first: 1, last: i === 3 ? 96 : 50, visible: i === 3 ? 100 : 90, echo: 25, front: 60,
    }))
    const config = { ...options, mode: 'echo-selection' }
    expect(scenarioOptions(config.mode)).toEqual({ mode: 'burst', refresh: 'selection', echo: true })
    const { summary } = report(samples, config)
    expect(summary.tail).toEqual({ p50: 40, p95: 40, max: 40 })
    expect(summary.echo).toEqual({ p50: 25, p95: 25, max: 25 })
    expect(summary.switchWait).toEqual({ p50: 30, p95: 40, max: 40 })
    for (const invalid of [0, -1, NaN, 91, 20.5]) {
      samples[1].echo = invalid
      expect(() => report(samples, config)).toThrow('Invalid echo timing')
    }
  })

  it.each(['paced-', 'fixed-native', 'echo-typo', 'paced-limit-native', 'immediate-selection'])(
    'rejects unknown or ambiguous variants %s', mode => {
      expect(() => scenarioOptions(mode)).toThrow()
    })

  it('reports burst timings from active rounds only and rejects inconsistent clocks', () => {
    const samples = fixture().map((row, i) => ({
      ...row, first: i, last: i + 5, visible: i + 10,
    }))
    const burst = { ...options, mode: 'burst' }
    const { summary } = report(samples, burst)
    expect(summary.first).toEqual({ p50: 8, p95: 15, max: 15 })
    expect(summary.last.p95).toBe(20)
    expect(summary.visible.p95).toBe(25)
    for (const invalid of [NaN, -1, 7, 1.5]) {
      samples[1].first = invalid
      expect(() => report(samples, burst)).toThrow('Invalid burst timing')
    }
  })

  it('compares medians of rounds 4–8 and the final five, excluding warmup and teardown', () => {
    const samples = fixture()
    samples[1].web = 150000
    samples[4].web = 100000
    samples[14].web = 120000
    samples[17].web = 40000
    const { summary, alerts } = report(samples, options)
    expect(summary.web).toEqual({ first: 60000, end: 60000, delta: 0, max: 150000, settled: 40000 })
    expect(alerts).toEqual([])
  })

  it('keeps independent memory, FD and process limits and accepts equality', () => {
    const samples = fixture()
    for (const row of samples.slice(11, 16)) {
      row.total += 32768
      row.web += 32769
      row.processes += 3
      row.fds += 9
    }
    expect(report(samples, options).alerts).toEqual(['view.web', 'view.fds', 'view.processes'])
  })

  it('preserves real PTY frame counts and checks idle growth without a GC sample', () => {
    const samples = fixture().slice(0, 16)
    const last = samples.at(-1)!
    const phases = renderPhases(options.rounds, 10).slice(samples.length)
    expect(phases).toEqual(['idle-5', 'idle-10', 'closed', 'closed-5', 'settled'])
    for (const [i, phase] of phases.entries()) {
      samples.push({ ...last, phase, nodes: i < 2 ? 200 : 90, at: last.at + 5000 * (i + 1) })
    }
    samples[17].web += 32769
    samples[20].fds += 9
    const config = { ...options, idleSeconds: 10 }
    const { summary, alerts } = report(samples, config)
    expect(alerts).toEqual(['view.idle-10.web', 'view.settled.fds'])
    expect(summary.web).toMatchObject({ idle: 92769, closed: 60000, settled: 60000 })
    expect(summary.frames).toBe(60)
    expect(summary.at).toBe(last.at)
    samples[19].frames++
    expect(() => report(samples, config)).toThrow('Unexpected idle output')
  })

  it.each([-5, 1, 605, Infinity])('rejects invalid idle windows (%s)', seconds => {
    expect(() => renderPhases(80, seconds)).toThrow()
  })

  it('checks the compile window and that terminal buffers disappear on close', () => {
    const rows = fixture().map((row, i) => ({
      ...row, compiles: Math.max(0, i - 10), bufferLines: i < 16 ? 2050 : 0,
    }))
    const config = { ...options, compile: true }
    expect(report(rows, config).summary).toMatchObject({
      compiles: 5, bufferLines: { first: 2050, max: 2050, end: 2050 },
    })
    for (const [index, count] of [[9, 1], [13, 1], [15, NaN]]) {
      const invalid = rows.map((row, i) => i === index ? { ...row, compiles: count } : row)
      expect(() => report(invalid, config)).toThrow('Invalid compilation progress')
    }
    expect(() => report(rows.map(row => ({ ...row, compiles: 0 })), config)).toThrow('No concurrent compile')
    rows[16].bufferLines = 1
    expect(() => report(rows, config)).toThrow('Live terminal after close')
    rows[6].bufferLines = 0
    expect(() => report(rows, config)).toThrow('Missing terminal buffers')
  })

  it('validates fixed replay framing and xterm refresh counters', () => {
    const samples = fixture().map((row, i) => ({
      ...row, frames: i * 2, acks: i * 2, renders: i, refreshedRows: i * 25,
    }))
    const replay = { ...options, mode: 'cold' }
    expect(report(samples, replay).summary.refreshedRows).toBe(375)
    samples[15].renders--
    expect(() => report(samples, replay)).toThrow('Missing xterm refresh')
    samples[15].renders++
    samples[15].frames++
    samples[15].acks++
    expect(() => report(samples, replay)).toThrow('Replay framing changed')
  })

  it.each(['missing', 'duplicate', 'metric', 'ack', 'dom'])('rejects a broken sample (%s)', fault => {
    const samples = fixture()
    if (fault === 'missing') samples.pop()
    if (fault === 'duplicate') samples[10].phase = '9'
    if (fault === 'metric') samples[6].web = NaN
    if (fault === 'ack') samples[8].acks = 0
    if (fault === 'dom') samples[17].nodes = 200
    expect(() => report(samples, options)).toThrow()
  })
})
