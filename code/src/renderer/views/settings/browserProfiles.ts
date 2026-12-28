import type { BrowserProfile } from '../../../shared/browser'
import regions from '../../../shared/regions.json'

const key = 'titora.browser.profiles.v1'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/
const validRegions = new Set(['auto', 'exit', ...regions.map(r => r.id)])

export function parseProfiles(source: string): BrowserProfile[] {
  const items: unknown = JSON.parse(source)
  if (!Array.isArray(items) || items.length > 64) throw new Error('invalid profiles')
  const ids = new Set<string>()
  return items.map(item => {
    const { id, name, network, node, region } = item
    if (typeof id !== 'string' || !uuid.test(id) || ids.has(id) ||
      typeof name !== 'string' || !name.trim() || name.length > 40 || /[\x00-\x1f\x7f]/.test(name) ||
      (network !== undefined && (typeof network !== 'string' || !network)) ||
      (node !== undefined && (typeof node !== 'string' || !node || node.length > 4096)) ||
      (!network && (region === 'exit' || node)) || !validRegions.has(region)) throw new Error('invalid profile')
    ids.add(id)
    return { id, name, network, node, region }
  })
}

export function loadProfiles() {
  try { return parseProfiles(localStorage.getItem(key) ?? '[]') } catch { return null }
}

export function saveProfiles(items: BrowserProfile[]) {
  const profiles = parseProfiles(JSON.stringify(items))
  localStorage.setItem(key, JSON.stringify(profiles))
  return profiles
}
