import { afterEach, expect, it, vi } from 'vitest'
import { useChatStore } from '../../src/renderer/stores/chat'
import type { ChatMeta } from '../../src/main/chat/chat-types'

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
