import { afterEach, describe, expect, it, vi } from 'vitest'
import { useCliVersions } from '../../src/renderer/stores/cliVersions'
import type { Progress } from '../../src/renderer/tauri/versions'

const state = useCliVersions.getState
afterEach(() => {
  useCliVersions.setState(useCliVersions.getInitialState(), true)
  vi.unstubAllGlobals()
})

describe('CLI release changes', () => {
  it('serializes clicks, cancels by id and ignores progress after completion', async () => {
    let done!: () => void
    let progress!: (progress: Progress) => void
    const change = vi.fn((_id, _engine, _action, callback) => {
      progress = callback
      return new Promise<void>(resolve => { done = resolve })
    })
    const cancel = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('window', { api: { cliVersions: { change, cancel } } })
    const task = state().run('claude', { kind: 'install' })
    await state().run('codex', { kind: 'system' })
    expect(change).toHaveBeenCalledTimes(1)
    progress({ stage: 'downloading', bytes: 8192 })
    expect(state().pending).toMatchObject({ stage: 'downloading', bytes: 8192 })
    progress({ stage: 'verifying' })
    expect(state().pending?.stage).toBe('verifying')
    await state().cancel()
    expect(cancel).toHaveBeenCalledWith(change.mock.calls[0][0])
    done()
    await task
    progress({ stage: 'downloading', bytes: 4096 })
    expect(state().pending).toBeUndefined()
    expect(state().revision).toBe(1)
  })

  it('does not publish a failed install as active and releases the slot for retry', async () => {
    const change = vi.fn().mockRejectedValueOnce('invalid_signature').mockResolvedValueOnce(undefined)
    vi.stubGlobal('window', { api: { cliVersions: { change } } })
    await state().run('codex', { kind: 'install' })
    expect(state().revision).toBe(0)
    expect(state().result?.error).toBe('versions.untrusted')
    await state().run('codex', { kind: 'activate', version: '0.177.4' })
    expect(state().revision).toBe(1)
    expect(state().result).toEqual({ engine: 'codex' })
  })
})
