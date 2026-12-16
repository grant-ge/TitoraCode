import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { useI18n } from '../i18n'
import { useDismiss } from './useDismiss'

interface Props {
  title: string
  onClose: () => void
  children: ReactNode
  className?: string
}

export function Modal({ title, onClose, children, className = '' }: Props) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  useDismiss('modal', true, onClose)
  return <dialog ref={ref} aria-label={title} className={'workspace-dialog ' + className}
    onCancel={event => { event.preventDefault(); onClose() }}
    onClick={event => { if (event.target === event.currentTarget) onClose() }}>
    {children}
  </dialog>
}

export function ConfirmDialog({ title, children, onClose, onConfirm, confirm, pending, cancel, extra }: Props & {
  onConfirm: () => void
  confirm: string
  pending?: boolean
  cancel?: string
  extra?: ReactNode
}) {
  const { t } = useI18n()
  return <Modal title={title} onClose={() => { if (!pending) onClose() }}>
    <section className="confirm-dialog">
      <h3>{title}</h3>
      {children}
      <div className="dialog-buttons">
        <button className="settings-action" disabled={pending} onClick={onClose}>{cancel || t('network.cancel')}</button>
        <button className="settings-action danger" data-testid="confirm-action" disabled={pending} onClick={onConfirm}>{confirm}</button>
        {extra}
      </div>
    </section>
  </Modal>
}
