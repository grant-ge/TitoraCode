import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetProject, readProjects, rememberProject, useRecentProjects } from '../../src/renderer/stores/projects'

describe('recent projects', () => {
  afterEach(() => {
    useRecentProjects.setState([], true)
    vi.unstubAllGlobals()
  })

  it('merges legacy paths without duplicates, then forgets only the selected directory', () => {
    const storage = new Map([
      ['titora-recent-projects', JSON.stringify(['/a', '/a/src', null])],
      ['titora-session-history', JSON.stringify([{ cwd: '/a' }, { cwd: '/b' }, {}, null])],
    ])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key),
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    })
    expect(readProjects()).toEqual(['/a', '/a/src', '/b'])
    useRecentProjects.setState(readProjects(), true)
    forgetProject('/a')
    expect(readProjects()).toEqual(['/a/src', '/b'])
    rememberProject('/b')
    expect(readProjects()).toEqual(['/b', '/a/src'])
  })

  it('keeps a bounded list if storage is corrupt or unavailable', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => '{',
      setItem: () => { throw new Error('storage disabled') },
    })
    expect(readProjects()).toEqual([])
    for (let n = 0; n < 30; n++) rememberProject('/' + n)
    expect(useRecentProjects.getState()).toHaveLength(20)
    expect(useRecentProjects.getState()[0]).toBe('/29')
  })
})
