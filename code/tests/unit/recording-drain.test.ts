import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'fs/promises'
import { join } from 'path'
import { tmpdir } from 'os'
import { SessionRecorder } from '@main/session/session-recorder'

let root: string
vi.mock('electron', () => ({ app: { getPath: () => root } }))
vi.mock('@main/logger', () => ({ default: { info: vi.fn(), warn: vi.fn() } }))
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'recording-')) })
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

it('flushes the final batch in order before recording its size and never recreates deleted sessions', async () => {
  const recorder = new SessionRecorder()
  recorder.startSession('abc', root, 'demo')
  const payload = '中文输出'.repeat(32)
  recorder.recordData('abc', payload)
  recorder.recordData('abc', 'done')
  void recorder.closeSession('abc')
  await recorder.drain()
  const raw = Buffer.from((await recorder.readPage('abc', 0))!.bytes).toString('utf8')
  expect(raw!.trim().split('\n').map(s => JSON.parse(s).d)).toEqual([payload, 'done'])
  expect(recorder.listSessions()[0].size).toBe(Buffer.byteLength(raw!))
  recorder.startSession('def', root, 'two')
  recorder.recordData('def', payload)
  await recorder.deleteSession('def')
  recorder.recordData('def', 'ignored')
  await expect(readFile(join(root, 'sessions/def.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('persists all final sizes when multiple recordings close together', async () => {
  const recorder = new SessionRecorder()
  for (let i = 0; i < 24; i++) {
    const id = 'session-' + i
    recorder.startSession(id, root, 'demo')
    recorder.recordData(id, 'terminal output'.repeat(100))
    void recorder.closeSession(id)
  }
  await recorder.drain()
  const restored = new SessionRecorder()
  await restored.drain()
  expect(restored.listSessions()).toHaveLength(24)
  expect(restored.listSessions().every(meta => meta.size > 0 && !!meta.closedAt)).toBe(true)
})
