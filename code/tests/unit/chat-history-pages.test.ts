import { afterEach, expect, it, vi } from 'vitest'
import { useChatStore } from '../../src/renderer/stores/chat'
import type { ChatMeta } from '../../src/shared/chat'

afterEach(() => vi.unstubAllGlobals())

it('joins a tool result to the previous page and preserves new messages', async () => {
  const id = 'chat-id'
  const history = vi.fn()
    .mockResolvedValueOnce({ before: 50, skipped: false, events: [
      { kind: 'tool_result', toolUseId: 't', content: 'ok', isError: false },
      { kind: 'text', delta: 'finished' },
    ] })
    .mockResolvedValueOnce({ before: null, skipped: false, events: [
      { kind: 'user_text', text: 'check it' },
      { kind: 'tool_use', name: 'Read', input: {}, id: 't' },
    ] })
  vi.stubGlobal('window', { api: { chat: { loadHistory: history } } })
  useChatStore.setState({ chats: [{ id } as ChatMeta], messages: {}, historyHead: {}, historyBefore: {} })
  await useChatStore.getState().selectChat(id)
  useChatStore.getState().appendEvent(id, { kind: 'user_text', text: 'next question' })
  await useChatStore.getState().loadEarlier(id)
  const messages = useChatStore.getState().messages[id]
  expect(messages.map(m => m.role)).toEqual(['user', 'assistant', 'user'])
  expect(messages[1].parts[0]).toMatchObject({ kind: 'tool', result: 'ok' })
  expect(messages[2].parts[0]).toMatchObject({ text: 'next question' })
})

it('keeps active and streaming histories while evicting old pages and cursors', async () => {
  const ids = Array.from({ length: 16 }, (_, i) => String(i))
  const store = useChatStore
  store.setState({
    messages: Object.fromEntries(ids.map(id => [id, []])),
    historyBefore: Object.fromEntries(ids.map(id => [id, 30])),
    inflight: { '1': { requestId: 'turn', streaming: true } },
  })
  await store.getState().selectChat('15')
  const state = store.getState()
  expect(Object.keys(state.messages)).toHaveLength(10)
  expect(state.messages['1']).toBeDefined()
  expect(state.messages['15']).toBeDefined()
  expect(Object.keys(state.historyBefore)).toEqual(Object.keys(state.messages))
})

it('discards pages that finish after the user moved to another project', async () => {
  const ids = Array.from({ length: 15 }, (_, i) => 'background-' + i)
  const loadHistory = vi.fn().mockResolvedValue({ before: null, skipped: false, events: [] })
  vi.stubGlobal('window', { api: { chat: { loadHistory } } })
  const store = useChatStore
  store.setState({
    chats: ids.map(id => ({ id }) as ChatMeta),
    messages: {}, historyBefore: {}, historySkipped: {}, historyHead: {}, inflight: {},
  })
  await Promise.all(ids.map(id => store.getState().selectChat(id)))
  expect(Object.keys(store.getState().messages)).toEqual([ids.at(-1)])
  expect(Object.keys(store.getState().historyBefore)).toEqual([ids.at(-1)])
  await store.getState().selectChat(ids[0])
  expect(loadHistory).toHaveBeenCalledTimes(ids.length + 1)
})

it('ignores an earlier failed read after the same chat loaded successfully', async () => {
  let fail!: (reason: Error) => void
  const pending = new Promise((_, reject) => { fail = reject })
  const loadHistory = vi.fn().mockReturnValueOnce(pending)
    .mockResolvedValue({ before: null, skipped: false, events: [{ kind: 'text', delta: 'ready' }] })
  vi.stubGlobal('window', { api: { chat: { loadHistory } } })
  const store = useChatStore
  const id = 'reopened'
  store.setState({ chats: [{ id } as ChatMeta], messages: {}, historyBefore: {}, historyHead: {} })
  const earlier = store.getState().selectChat(id)
  await store.getState().selectChat(id)
  fail(Error('stale'))
  await earlier
  expect(store.getState().messages[id][0].parts[0]).toMatchObject({ text: 'ready' })
})

it('reuses the weight of unchanged history and rechecks it after an edit', async () => {
  const store = useChatStore
  const original = [{ id: 'm', role: 'assistant' as const, parts: [{ kind: 'text' as const, text: 'short' }] }]
  store.setState({
    messages: { pinned: [], other: original },
    inflight: {}, historyBefore: {}, historyHead: {}, historySkipped: {},
  })
  const stringify = vi.spyOn(JSON, 'stringify')
  try {
    await store.getState().selectChat('pinned')
    await store.getState().selectChat('pinned')
    expect(stringify.mock.calls.filter(([arg]) => Array.isArray(arg) && arg[0] === original)).toHaveLength(1)
  } finally {
    stringify.mockRestore()
  }
  store.getState().appendEvent('other', { kind: 'text', delta: 'x'.repeat(4 * 1024 * 1024) })
  await store.getState().selectChat('pinned')
  expect(store.getState().messages.other).toBeUndefined()
})
