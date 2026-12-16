import { afterEach, describe, expect, it, vi } from 'vitest'
import { useUpdates } from '../../src/renderer/stores/updates'
import type { Progress } from '../../src/renderer/tauri/updates'

const state = useUpdates.getState
const asset = { version: '1.5.0', sha256: 'a'.repeat(64), size: 1234 }
const snapshot = { current: '1.4.0', channel: 'preview', cached: [asset], catalog: { latest: asset, backup: null } }

afterEach(() => {
  useUpdates.setState(useUpdates.getInitialState(), true)
  vi.unstubAllGlobals()
})

describe('release state', () => {
  it('keeps recovery available when the channel is unreachable and drops the stale offer', async () => {
    const run = vi.fn().mockResolvedValueOnce(snapshot).mockRejectedValueOnce('release_missing')
    vi.stubGlobal('window', { api: { updates: { run } } })
    await state().run({ kind: 'check' })
    await state().run({ kind: 'check' })
    expect(state().snapshot?.catalog).toBeNull()
    expect(state().snapshot?.cached).toEqual([asset])
    expect(state().message).toBe('release.missing')
  })

  it('allows a damaged image to be downloaded again', async () => {
    const run = vi.fn().mockRejectedValueOnce('update_corrupt').mockResolvedValue(snapshot)
    vi.stubGlobal('window', { api: { updates: { run } } })
    await state().run({ kind: 'open', asset })
    await state().run({ kind: 'check' })
    expect(state().rejected).toBe(asset.sha256)
    await state().run({ kind: 'download', asset })
    expect(state().rejected).toBeUndefined()
    expect(state().message).toBe('release.saved')
  })

  it('serializes changes and ignores a late download notification', async () => {
    let finish!: () => void
    let report!: (event: Progress) => void
    const cancel = vi.fn().mockResolvedValue(undefined)
    const run = vi.fn((_id, _action, callback) => {
      report = callback
      return new Promise((_, reject) => { finish = () => reject('cancelled') })
    })
    vi.stubGlobal('window', { api: { updates: { run, cancel } } })
    const task = state().run({ kind: 'download', asset })
    await state().run({ kind: 'check' })
    expect(run).toHaveBeenCalledTimes(1)
    report({ stage: 'downloading', bytes: 123 })
    expect(state().pending?.progress).toMatchObject({ bytes: 123 })
    state().cancel()
    expect(cancel).toHaveBeenCalledWith(run.mock.calls[0][0])
    finish()
    await task
    report({ stage: 'verifying' })
    expect(state().pending).toBeUndefined()
    expect(state().message).toBe('release.cancelled')
  })
})
