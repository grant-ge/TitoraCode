import type { Terminal } from '@xterm/xterm'

// xterm 6 renders a row by replacing its children with freshly built spans.
// Only coalesce the simple text case. In particular a search highlight, link,
// cursor or ANSI change must never inherit the preceding row's attributes.
function plainCell(node: Node | string | null): node is HTMLSpanElement {
  if (!(node instanceof HTMLSpanElement) || node.firstChild?.nodeType !== Node.TEXT_NODE ||
      node.firstChild !== node.lastChild) return false
  return node.attributes.length === Number(node.hasAttribute('class')) + Number(node.hasAttribute('style'))
}

function updateText(row: Element, next: (Node | string)[]) {
  if (!next.length || row.childNodes.length !== next.length) return false
  // Validate the entire row before writing. A mismatch anywhere goes through
  // the native replaceChildren call with the original arguments.
  let old = row.firstChild
  for (const cell of next) {
    if (!plainCell(old) || !plainCell(cell) || cell.parentNode ||
        old.getAttribute('class') !== cell.getAttribute('class') ||
        old.getAttribute('style') !== cell.getAttribute('style')) return false
    old = old.nextSibling
  }
  old = row.firstChild
  for (const cell of next) {
    const text = old!.firstChild as Text
    const value = ((cell as Node).firstChild as Text).data
    if (text.data !== value) text.data = value
    old = old!.nextSibling
  }
  return true
}

// Scope the adapter to this terminal's aria-hidden DOM rows. Leave prototypes,
// the accessibility tree, parser, scrollback and xterm's scheduling untouched.
export function reuseTerminalRows(term: Terminal) {
  const rows = term.element?.querySelector('.xterm-screen > .xterm-rows[aria-hidden="true"]')
  if (!rows || term.options.screenReaderMode) return
  const native = Element.prototype.replaceChildren
  function replace(this: Element, ...next: (Node | string)[]) {
    if (this.parentNode !== rows || term.options.screenReaderMode || !updateText(this, next)) {
      native.apply(this, next)
    }
  }
  function attach(node: Node) {
    if (node instanceof HTMLDivElement && !Object.hasOwn(node, 'replaceChildren') &&
        node.replaceChildren === native) {
      Reflect.defineProperty(node, 'replaceChildren', { value: replace, configurable: true, writable: true })
    }
  }
  function detach(node: Node) {
    if (node instanceof HTMLDivElement && node.replaceChildren === replace) Reflect.deleteProperty(node, 'replaceChildren')
  }
  // Only row insertions/removals (resize), never the text or cells inside them.
  const observer = new MutationObserver(changes => {
    for (const change of changes) {
      change.removedNodes.forEach(detach)
      change.addedNodes.forEach(attach)
    }
  })
  observer.observe(rows, { childList: true })
  rows.childNodes.forEach(attach)
  return () => {
    for (const change of observer.takeRecords()) change.removedNodes.forEach(detach)
    observer.disconnect()
    rows.childNodes.forEach(detach)
  }
}
