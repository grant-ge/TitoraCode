import { useEffect } from 'react'
import { useChatStore } from '../../../stores/chat'

export function useChatList(enabled = true): void {
  const loadChatList = useChatStore((s) => s.loadChatList)

  useEffect(() => {
    if (!enabled) return
    const refresh = () => { void loadChatList().catch(error => console.warn('Chat list unavailable', error)) }
    refresh()
    const off = window.api.chat.onListChanged(refresh)
    return () => { off() }
  }, [loadChatList, enabled])
}
