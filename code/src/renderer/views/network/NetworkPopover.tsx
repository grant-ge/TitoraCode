import { useDismiss } from '../../components/useDismiss'
import { useLayoutEffect, useRef } from 'react'
import { NodeMenu } from './NodeMenu'
import { useI18n } from '../../i18n'

interface NetworkPopoverProps {
  anchorEl: HTMLElement | null
  onClose: () => void
  onSettings: () => void
  pickNode: boolean
}

export function NetworkPopover({ anchorEl, onClose, onSettings, pickNode }: NetworkPopoverProps) {
  const { t } = useI18n()
  const popover = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const menu = popover.current
    if (!anchorEl || !menu) return
    const update = () => {
      const rect = anchorEl.getBoundingClientRect()
      menu.style.right = Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, window.innerWidth - rect.right)) + 'px'
      menu.style.top = (rect.bottom + 7) + 'px'
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(anchorEl)
    window.addEventListener('resize', update)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', update)
    }
  }, [anchorEl])
  useLayoutEffect(() => {
    const dismiss = (e: MouseEvent) => {
      if (e.target instanceof Node && !popover.current?.contains(e.target) && !anchorEl?.contains(e.target)) onClose()
    }
    window.addEventListener('mousedown', dismiss)
    return () => window.removeEventListener('mousedown', dismiss)
  }, [anchorEl, onClose])
  useDismiss('menu', true, () => { onClose(); anchorEl?.focus() })
  return <div ref={popover} className="node-popover network-panel" role="dialog" aria-label={t('settings.network')}>
    <NodeMenu onSettings={onSettings} pickNode={pickNode} />
  </div>
}
