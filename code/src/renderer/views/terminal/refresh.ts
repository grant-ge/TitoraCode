import type { Terminal } from '@xterm/xterm'

// In xterm 6's DOM renderer every scroll requests a selection redraw,
// including when the selection is already empty. That path paints all rows
// outside of the normal frame scheduler and synchronized-output checks.
// Keep the private dependency local to one instance and one method.
interface RenderService {
  handleSelectionChanged(start: number[] | undefined, end: number[] | undefined, column: boolean): void
}

export function filterTerminalSelection(term: Terminal, active: () => boolean) {
  const service = (term as Terminal & { _core?: { _renderService?: RenderService } })._core?._renderService
  if (typeof service?.handleSelectionChanged !== 'function' || service.handleSelectionChanged.length !== 3 ||
      Object.hasOwn(service, 'handleSelectionChanged') ||
      !term.element?.querySelector('.xterm-screen > .xterm-rows[aria-hidden="true"]')) return

  const select = service.handleSelectionChanged.bind(service)
  let empty = !term.hasSelection()
  let pending = false
  let disposed = false

  function atLiveTail() {
    const buffer = term.buffer.active
    return !term.options.screenReaderMode && buffer.type === 'normal' && buffer.viewportY === buffer.baseY
  }

  function selection(start: number[] | undefined, end: number[] | undefined, column: boolean) {
    if (disposed) return select(start, end, column)
    const clear = start === undefined && end === undefined && column === false
    // Trimming scrollback can change visible rows even when the parser
    // dirtied only off-screen rows. Never skip that redraw or a first clear.
    if (empty && clear && atLiveTail()) {
      if (!active()) pending = true
      return
    }
    pending = false
    empty = clear
    select(start, end, column)
  }

  if (!Reflect.defineProperty(service, 'handleSelectionChanged', {
    value: selection, writable: true, configurable: true,
  })) return

  return {
    reveal() {
      // The background renderer may still be paused by IntersectionObserver.
      // Deliver one deferred empty update before the tab's first visible frame.
      if (!pending || disposed) return
      pending = false
      if (service.handleSelectionChanged === selection && atLiveTail() &&
          !term.hasSelection() && !term.modes.synchronizedOutputMode) select(undefined, undefined, false)
    },
    dispose() {
      if (disposed) return
      disposed = true
      if (service.handleSelectionChanged === selection) Reflect.deleteProperty(service, 'handleSelectionChanged')
    },
  }
}
