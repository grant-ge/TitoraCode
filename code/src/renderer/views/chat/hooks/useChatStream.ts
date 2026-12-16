import { useEffect } from 'react'
import { useChatStore } from '../../../stores/chat'

/**
 * Subscribes to chat:stream and chat:end exactly once. Mount at the app root
 * (TerminalApp) so events keep flowing even when switching between chats.
 */
export function useChatStream(): void {
  useEffect(() => {
    const off1 = window.api.chat.onStream((p) => {
      const state = useChatStore.getState()
      const chatId = state.findChatByRequestId(p.requestId)
      if (!chatId) return
      state.appendEvent(chatId, p.event)
    })
    const off2 = window.api.chat.onEnd((payload) => {
      const state = useChatStore.getState()
      const chatId = state.findChatByRequestId(payload.requestId)
      if (!chatId) return
      state.markEnded(chatId, payload)
    })
    return () => {
      off1()
      off2()
    }
  }, [])
}
