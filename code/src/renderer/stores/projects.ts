import { create } from 'zustand'

const key = 'titora-recent-projects'
const legacyKey = 'titora-session-history'
const limit = 20

function readList(name: string): unknown[] {
  try {
    const value = JSON.parse(localStorage.getItem(name) || '[]')
    return Array.isArray(value) ? value.slice(0, limit) : []
  } catch {
    return []
  }
}

// Older sidebars stored a second list of synthetic sessions. Keep the paths
// through migration without treating those records as running terminals.
export function readProjects(): string[] {
  const oldPaths = readList(legacyKey).map(item =>
    item && typeof item === 'object' && 'cwd' in item ? item.cwd : undefined)
  const paths = [...readList(key), ...oldPaths].filter((path): path is string =>
    typeof path === 'string' && path.length > 0)
  return [...new Set(paths)].slice(0, limit)
}

export const useRecentProjects = create<string[]>(readProjects)

export function rememberProject(cwd: string) {
  save([cwd, ...useRecentProjects.getState().filter(item => item !== cwd)].slice(0, limit))
}

export function forgetProject(cwd: string) {
  save(useRecentProjects.getState().filter(item => item !== cwd))
}

function save(paths: string[]) {
  useRecentProjects.setState(paths, true)
  try {
    localStorage.setItem(key, JSON.stringify(paths))
    localStorage.removeItem(legacyKey)
  } catch { /* Keep the list usable when storage is disabled. */ }
}
