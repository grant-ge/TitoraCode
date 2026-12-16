import { useI18n } from '../../../i18n'
import { useChatDrafts, editDraft, submitDraft } from '../../../stores/chatDrafts'
import { useRef, useState, useEffect } from 'react'
import { useChatStore } from '../../../stores/chat'

interface Props {
  chatId: string
}

export function ChatInput({ chatId }: Props) {
  const send = useChatStore((s) => s.send)
  const cancel = useChatStore((s) => s.cancel)
  const streaming = useChatStore((s) => !!s.inflight[chatId]?.streaming)
  const { t } = useI18n()
  const value = useChatDrafts(s => s.get(chatId)?.text ?? '')
  const [failure, setFailure] = useState<'chat.sendFailed' | 'chat.limit'>()
  const pending = useRef(false)
  const taRef = useRef<HTMLTextAreaElement | null>(null)

  // Auto-grow
  useEffect(() => {
    const el = taRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight, 200) + 'px'
  }, [value])

  const submit = async () => {
    if (!value.trim() || streaming || pending.current) return
    pending.current = true
    setFailure(undefined)
    try {
      await submitDraft(chatId, send)
    } catch {
      setFailure('chat.sendFailed')
    } finally {
      pending.current = false
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends; Shift+Enter inserts newline
    if (e.nativeEvent.isComposing) return
    if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) {
      e.preventDefault()
      submit()
    }
  }

  return (
    <div style={{
      borderTop: '1px solid var(--border)',
      padding: '12px 24px 16px',
      background: 'var(--bg-primary)',
    }}>
      {failure && <p role="alert" className="node-error">{t(failure)}</p>}
      <div style={{
        maxWidth: 780,
        margin: '0 auto',
        display: 'flex',
        alignItems: 'flex-end',
        gap: 8,
        background: 'var(--bg-secondary)',
        border: '1px solid var(--border)',
        borderRadius: 12,
        padding: 8,
      }}>
        <textarea
          ref={taRef}
          autoFocus
          aria-label={t('chat.message')}
          value={value}
          onChange={e => setFailure(editDraft(chatId, e.target.value) ? undefined : 'chat.limit')}
          onKeyDown={onKeyDown}
          placeholder={streaming ? t('chat.streaming') : t('chat.message')}
          disabled={streaming}
          rows={1}
          style={{
            flex: 1,
            minWidth: 0,
            resize: 'none',
            border: 'none',
            outline: 'none',
            background: 'transparent',
            color: 'var(--text-primary)',
            fontSize: 14,
            lineHeight: 1.5,
            fontFamily: 'inherit',
            padding: '6px 4px',
            maxHeight: 200,
          }}
        />
        {streaming ? (
          <button
            onClick={() => cancel(chatId)}
            data-testid="chat-cancel" title={t('network.cancel')}
            style={buttonStyle('var(--error)')}
          >
            ⏹
          </button>
        ) : (
          <button
            onClick={submit}
            disabled={!value.trim()}
            data-testid="chat-send" title={t('chat.send')}
            style={buttonStyle(value.trim() ? 'var(--accent)' : 'var(--bg-tertiary)')}
          >
            ↑
          </button>
        )}
      </div>
    </div>
  )
}

function buttonStyle(bg: string): React.CSSProperties {
  return {
    width: 32,
    height: 32,
    borderRadius: 8,
    background: bg,
    color: '#fff',
    border: 'none',
    cursor: 'pointer',
    fontSize: 16,
    flex: '0 0 32px',
  }
}
