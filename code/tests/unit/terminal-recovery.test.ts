import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTerminalStore as store } from '../../src/renderer/stores/terminal'
import type { TerminalSession } from '../../src/shared/terminal'

const session = (id: string, exited = false): TerminalSession => ({
  id, exited, cwd: '/work/' + id, environmentVersion: 1, environmentKey: 'local',
  timeZone: 'UTC', region: 'local',
})

describe('terminal session recovery', () => {
  const sessions = vi.fn<() => Promise<TerminalSession[]>>()
  const storage = { getItem: vi.fn(), setItem: vi.fn() }

  beforeEach(() => {
    vi.resetAllMocks()
    store.setState(store.getInitialState(), true)
    vi.stubGlobal('window', { api: { pty: { sessions } } })
    vi.stubGlobal('sessionStorage', storage)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('keeps live shells and notifies listeners when storage is unavailable', async () => {
    const unavailable = () => { throw new Error('storage disabled') }
    storage.getItem.mockImplementation(unavailable)
    storage.setItem.mockImplementation(unavailable)
    sessions.mockResolvedValue([session('one'), session('two'), session('old', true)])
    const notify = vi.fn()
    const unsubscribe = store.subscribe(notify)
    try {
      await store.getState().restore()
      expect(store.getState()).toMatchObject({ recovery: 'ready', activeTabId: 'two' })
      expect(notify).toHaveBeenCalledTimes(2)
      expect(storage.setItem).toHaveBeenCalled()
    } finally {
      unsubscribe()
    }
  })

  it.each([
    ['old,missing,one,one,two', 'one'],
    ['one,' + 'x'.repeat(4096), 'two'],
  ])('uses only known IDs from bounded saved history', async (saved, active) => {
    storage.getItem.mockReturnValue(saved)
    sessions.mockResolvedValue([session('one'), session('two'), session('old', true)])
    await store.getState().restore()
    expect(store.getState().activeTabId).toBe(active)
    expect([...store.getState().recent].sort()).toEqual(['old', 'one', 'two'])
  })

  it('merges concurrent changes once without reviving a closed tab', async () => {
    sessions.mockResolvedValue([session('a'), session('a'), session('b'), session('c')])
    const { restore, addTab, removeTab } = store.getState()
    const pending = restore()
    void restore()
    addTab(session('b'))
    removeTab('b')
    addTab({ ...session('c'), cwd: '/new/path', engine: 'codex' })
    expect(storage.setItem).not.toHaveBeenCalled()
    await pending
    await restore()
    expect(sessions).toHaveBeenCalledOnce()
    expect(store.getState()).toMatchObject({
      recovery: 'ready', activeTabId: 'c', closedDuringRestore: [],
      tabs: [{ id: 'a' }, { id: 'c', cwd: '/new/path', title: 'Codex · path' }],
    })
  })

  it('selects the new shell if the native snapshot arrived before the create response', async () => {
    sessions.mockResolvedValue([session('initial'), session('new')])
    storage.getItem.mockReturnValue('initial')
    const { restore, addTab, setActiveTab } = store.getState()
    await restore()
    expect(store.getState().activeTabId).toBe('initial')
    addTab(session('new'))
    setActiveTab('gone')
    expect(store.getState()).toMatchObject({ activeTabId: 'new', recent: ['new', 'initial'] })
    expect(store.getState().tabs).toHaveLength(2)
  })

  it('allows retry after failure or timeout and ignores a late snapshot', async () => {
    vi.useFakeTimers()
    let finish!: (rows: TerminalSession[]) => void
    sessions.mockRejectedValueOnce(new Error('IPC disconnected'))
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockResolvedValueOnce([session('current')])
    const { restore } = store.getState()
    await restore()
    expect(store.getState().recovery).toBe('failed')
    const slow = restore()
    await vi.advanceTimersByTimeAsync(8001)
    await slow
    expect(store.getState().recovery).toBe('failed')
    await restore()
    finish([session('stale')])
    await Promise.resolve()
    expect(store.getState()).toMatchObject({ recovery: 'ready', recent: ['current'] })
    expect(vi.getTimerCount()).toBe(0)
  })
})
