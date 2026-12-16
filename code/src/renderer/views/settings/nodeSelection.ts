import type { NodeDelay } from '../../../shared/network'

export function matchesNode(name: string, query: string) {
  return name.toLowerCase().includes(query.trim().toLowerCase())
}

// Use catalog order as a deterministic tiebreaker. Completion order of the
// concurrent probes can change on every run. Never select a stale name.
export function rankNodes(names: string[], samples: NodeDelay[], current?: string) {
  const delays = new Map(samples.map(row => [row.name, row.delay]))
  return names.map(name => {
    const ms = delays.get(name)
    const delay = ms != null && Number.isSafeInteger(ms) && ms > 0 ? ms : null
    return { name, delay }
  }).sort((a, b) => {
    if (a.delay === b.delay) return Number(b.name === current) - Number(a.name === current)
    return (a.delay ?? Infinity) - (b.delay ?? Infinity)
  })
}

export function fastestMatch(ranked: NodeDelay[], query: string) {
  return ranked.find(row => row.delay !== null && matchesNode(row.name, query))
}
