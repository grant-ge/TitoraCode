import { describe, expect, it } from 'vitest'
import { fastestMatch, rankNodes } from '../../src/renderer/views/settings/nodeSelection'

describe('one-shot node selection', () => {
  const names = ['Tokyo A', 'Tokyo B', '新加坡']
  const samples = [
    { name: '新加坡', delay: 8 },
    { name: 'Tokyo B', delay: 14 },
    { name: 'Tokyo A', delay: 14 },
  ]

  it('picks only from the current catalog and current search', () => {
    const ranked = rankNodes(names, [...samples, { name: 'stale', delay: 1 }])
    expect(fastestMatch(ranked, '')?.name).toBe('新加坡')
    expect(fastestMatch(ranked, '  tOKYo ')?.name).toBe('Tokyo A')
    expect(fastestMatch(ranked, '新')?.delay).toBe(8)
    expect(fastestMatch(ranked, 'gone')).toBeUndefined()
  })

  it('keeps the current choice on ties regardless of completion order', () => {
    for (const order of [samples, [...samples].reverse()]) {
      const ranked = rankNodes(names, order, 'Tokyo B')
      expect(fastestMatch(ranked, 'Tokyo')?.name).toBe('Tokyo B')
      expect(fastestMatch(ranked, '')?.name).toBe('新加坡')
    }
  })

  it.each([null, -1, 0, 1.2, NaN, Infinity])('does not select invalid or missing latency (%s)', delay => {
    const ranked = rankNodes(names, [{ name: names[0], delay }])
    expect(ranked.map(row => row.name)).toEqual(names)
    expect(fastestMatch(ranked, '')).toBeUndefined()
  })
})
