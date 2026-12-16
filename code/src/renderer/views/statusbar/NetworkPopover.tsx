import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { NodeMenu } from './NodeMenu'
import { useI18n } from '../../i18n'

interface NetworkPopoverProps {
  anchorEl: HTMLElement | null
  onClose: () => void
  onSettings: () => void
}

export function NetworkPopover({ anchorEl, onClose, onSettings }: NetworkPopoverProps) {
  const { t } = useI18n()
  const popoverRef = useRef<HTMLDivElement>(null)

  // Compute popover position from anchor rect. The anchor (NetworkIndicator)
  // lives in the StatusBar which may be offset horizontally by the Sidebar,
  // so we cannot hardcode `left`. useLayoutEffect runs synchronously after
  // DOM commit but before paint, so the popover is positioned correctly on
  // first render (no visible flash). Re-compute on window resize.
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null)
  useLayoutEffect(() => {
    const update = () => {
      if (!anchorEl) return
      const rect = anchorEl.getBoundingClientRect()
      const POPOVER_WIDTH = 340
      const MARGIN = 8
      // Align popover's left with the anchor, but keep it fully on-screen.
      let left = rect.left
      if (left + POPOVER_WIDTH + MARGIN > window.innerWidth) {
        left = window.innerWidth - POPOVER_WIDTH - MARGIN
      }
      if (left < MARGIN) left = MARGIN
      // Pop upward: bottom = viewport height - anchor's top + 4px gap
      const bottom = window.innerHeight - rect.top + 4
      setPos({ left, bottom })
    }
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [anchorEl])

  // Close on click outside
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (!popoverRef.current) return
      const target = e.target as Node
      if (popoverRef.current.contains(target)) return
      if (anchorEl && anchorEl.contains(target)) return
      onClose()
    }
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', escape)
    window.addEventListener('mousedown', handler)
    return () => {
      window.removeEventListener('keydown', escape)
      window.removeEventListener('mousedown', handler)
    }
  }, [anchorEl, onClose])

  if (!pos) return null
  return (
    <div ref={popoverRef} className="node-popover" role="dialog" aria-label={t('settings.network')}
      style={{ left: pos.left, bottom: pos.bottom }}>
      <NodeMenu onSettings={onSettings} />
    </div>
  )
}
