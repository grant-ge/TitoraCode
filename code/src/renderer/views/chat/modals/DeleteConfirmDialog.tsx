import { ConfirmDialog } from '../../../components/Modal'
import { useI18n } from '../../../i18n'
import type { ChatMeta } from '../../../../shared/chat'

interface Props {
  chat: ChatMeta
  onCancel: () => void
  onConfirm: () => void
}

export function DeleteConfirmDialog({ chat, onCancel, onConfirm }: Props) {
  const { t } = useI18n()
  return <ConfirmDialog title={t('chat.remove')} onClose={onCancel} onConfirm={onConfirm} confirm={t('profiles.delete')}>
    <strong>{chat.title}</strong>
    <p>{t('chat.removeHint')}</p>
  </ConfirmDialog>
}
