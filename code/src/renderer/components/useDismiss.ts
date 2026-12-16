import { useLayoutEffect, useRef } from 'react'

// One capture listener routes dismissal to just one surface. Registering
// a callback again on every render would reorder overlapping surfaces.
const priority = { preview: 1, history: 1, chat: 1, search: 2, menu: 3, modal: 4 }
type Layer = keyof typeof priority
const layers = new Map<() => void, Layer>()

// The host adapter can register its capture handler before React mounts.
export function reservesShortcut(key: string) {
  if (key === 'w') return layers.size > 0
  for (const layer of layers.values()) if (priority[layer] >= priority.menu) return true
  return false
}

function handleKey(event: KeyboardEvent) {
  if (event.defaultPrevented || event.isComposing) return
  const closeWindow = !event.shiftKey && !event.altKey && (window.api.platform === 'darwin' ? event.metaKey : event.ctrlKey) && event.key.toLowerCase() === 'w'
  if (event.key !== 'Escape' && !closeWindow) return
  let top: (() => void) | undefined
  let rank = 0
  for (const [close, layer] of layers) {
    if (priority[layer] >= rank) {
      top = close
      rank = priority[layer]
    }
  }
  if (!top) return
  // A rename field handles its own Escape.
  if (event.key === 'Escape' && rank < priority.modal &&
    event.target instanceof Element && event.target.closest('[data-inline-rename]')) return
  event.preventDefault()
  event.stopImmediatePropagation()
  if (!event.repeat) top()
}

export function useDismiss(layer: Layer, enabled: boolean, onClose: () => void) {
  const latest = useRef(onClose)
  useLayoutEffect(() => { latest.current = onClose })
  useLayoutEffect(() => {
    if (!enabled) return
    const close = () => latest.current()
    layers.set(close, layer)
    if (layers.size === 1) window.addEventListener('keydown', handleKey, true)
    return () => {
      layers.delete(close)
      if (!layers.size) window.removeEventListener('keydown', handleKey, true)
    }
  }, [enabled, layer])
}
