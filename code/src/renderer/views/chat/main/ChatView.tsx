import { basename } from '../../../paths'
import { NextCli } from '../../../components/CliSource'
import { useChatStore } from '../../../stores/chat'
import { MessageList } from './MessageList'
import { ChatInput } from '../input/ChatInput'

interface Props { chatId: string }

export function ChatView({ chatId }: Props) {
  const chat = useChatStore((s) => s.chats.find((c) => c.id === chatId))
  const ready = useChatStore(s => !!s.messages[chatId])
  if (!chat) return null

  return (
    <div
      style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, position: 'relative' }}
    >
      <div style={{
        padding: '10px 24px',
        borderBottom: '1px solid var(--border)',
        fontSize: 13,
        color: 'var(--text-secondary)',
      }}>
        <span title={chat.cwd}>
          {chat.engine === 'codex' ? 'Codex' : 'Claude'} · {basename(chat.cwd)}
        </span>
        <NextCli engine={chat.engine} chat />
      </div>
      <MessageList key={chatId} chatId={chatId} />
      {ready && <ChatInput key={chatId} chatId={chatId} />}
    </div>
  )
}
