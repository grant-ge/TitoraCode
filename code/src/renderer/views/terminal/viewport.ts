import type { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { reuseTerminalRows } from './rowUpdates'
import { filterTerminalSelection } from './refresh'

// Avoid discarding a display that the user is switching straight back to.
export const backgroundGraceMs = 3000

// xterm 6's DOM renderer replaces these spans when it paints a row. Retain
// the actual row elements, selection layer, input, and both parser buffers.
// Unknown renderers or changed markup must keep their entire display.
function releaseHiddenRows(term: Terminal) {
  const root = term.element
  if (!root || root.getClientRects().length || term.options.screenReaderMode || term.modes.synchronizedOutputMode) return false
  const rows = root.querySelector('.xterm-screen > .xterm-rows[aria-hidden="true"]')
  if (!rows || rows.childNodes.length !== term.rows) return false
  for (const row of rows.childNodes) {
    if (row.nodeName !== 'DIV') return false
    for (const cell of row.childNodes) {
      if (cell.nodeName !== 'SPAN' || (cell as Element).childElementCount) return false
    }
  }
  for (const row of rows.children) row.replaceChildren()
  return true
}

// One parser and one scrollback for the lifetime of the PTY subscription.
export function terminalViewport(
  term: Terminal,
  container: HTMLElement,
  resize: (cols: number, rows: number) => void,
  reuseRows = false,
) {
  let restoreRows: (() => void) | undefined
  let selection: ReturnType<typeof filterTerminalSelection>
  let fitAddon: FitAddon | undefined
  let search: SearchAddon | undefined
  let observer: ResizeObserver | undefined
  let releaseTimer: ReturnType<typeof setTimeout> | undefined
  let repaint = false
  let disposed = false
  let lastLayout = ''
  let lastSize = ''

  function fit() {
    if (disposed || !observer || !fitAddon) return
    const width = container.offsetWidth
    const height = container.offsetHeight
    const layout = [width, height, term.options.fontSize].join('/')
    if (!width || !height || layout === lastLayout) return
    fitAddon.fit()
    lastLayout = layout
    const size = term.cols + 'x' + term.rows
    if (lastSize !== size) {
      resize(term.cols, term.rows)
      lastSize = size
    }
  }

  function attach() {
    if (fitAddon) return
    fitAddon = new FitAddon()
    term.loadAddon(fitAddon)
    term.open(container)
    if (reuseRows) {
      restoreRows = reuseTerminalRows(term)
      selection = filterTerminalSelection(term, () => !!observer)
    }
  }

  function releaseSearch() {
    search?.dispose()
    search = undefined
  }

  function suspend() {
    if (disposed || !fitAddon) return
    observer?.disconnect()
    observer = undefined
    // SearchAddon remembers whether Next starts at the start or end of
    // the current match. Preserve an active match across tab switches.
    if (search && !term.hasSelection()) releaseSearch()
    if (releaseTimer !== undefined || repaint) return
    releaseTimer = setTimeout(() => {
      releaseTimer = undefined
      if (!disposed && !observer) repaint = releaseHiddenRows(term)
    }, backgroundGraceMs)
  }

  return {
    open() {
      if (disposed || observer) return
      clearTimeout(releaseTimer)
      releaseTimer = undefined
      attach()
      observer = new ResizeObserver(fit)
      observer.observe(container)
      fit()
      selection?.reveal()
      if (repaint) {
        term.refresh(0, term.rows - 1)
        repaint = false
      }
    },
    suspend,
    fit,
    get search() {
      if (!observer || disposed) return undefined
      if (!search) {
        search = new SearchAddon()
        term.loadAddon(search)
      }
      return search
    },
    releaseSearch,
    // OSC color queries need the theme service installed by open(). A
    // trailing ESC may start an OSC in the next frame. Background queries
    // must not reactivate the resize observer or the search cache.
    beforeWrite(data: string) {
      if (!disposed && !fitAddon && /\x1b(?!\[)|[\x80-\x9f]/.test(data)) {
        attach()
        suspend()
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      clearTimeout(releaseTimer)
      observer?.disconnect()
      selection?.dispose()
      restoreRows?.()
      // Loaded addons are owned by the terminal.
      term.dispose()
    },
  }
}
