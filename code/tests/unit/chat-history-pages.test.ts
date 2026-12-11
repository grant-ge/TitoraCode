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
