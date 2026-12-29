import type { Terminal } from '@xterm/xterm'

// WebKitGTK can issue several Process keydowns (229) for one commit, then
// insertText after compositionend. xterm 6 schedules a textarea diff per 229.
// Own just this IME sequence so deferred reads cannot replay an earlier line.
export function linuxIme(container: HTMLElement, term: Terminal) {
  const listeners = new AbortController()
  const capture = { capture: true, signal: listeners.signal }
  let composing = false
  let processKey = false
  let echo: string | undefined
  let reset: ReturnType<typeof setTimeout> | undefined
  let preview: HTMLElement | undefined

  function clearEcho() {
    clearTimeout(reset)
    echo = undefined
  }

  function endPreview() {
    composing = false
    processKey = false
    preview?.remove()
    preview = undefined
  }

  function commit(text: string) {
    clearEcho()
    // Only a trailing DOM notification in the same event cycle is redundant.
    // A new keystroke or composition, even for identical text, is independent.
    echo = text
    reset = setTimeout(clearEcho, 0)
    if (text) term.input(text, true)
  }

  container.addEventListener('keydown', event => {
    if (event.target !== term.textarea) return
    clearEcho()
    processKey = event.keyCode === 229 || event.key === 'Process'
    if (processKey || composing || event.isComposing) event.stopPropagation()
  }, capture)
  container.addEventListener('keypress', event => {
    if (event.target === term.textarea && (processKey || composing || event.isComposing)) event.stopPropagation()
  }, capture)
  container.addEventListener('keyup', event => {
    if (event.target === term.textarea) processKey = false
  }, capture)

  container.addEventListener('compositionstart', event => {
    if (event.target !== term.textarea) return
    event.stopPropagation()
    clearEcho()
    endPreview()
    composing = true
  }, capture)
  container.addEventListener('compositionupdate', event => {
    const input = term.textarea
    if (!input || event.target !== input) return
    event.stopPropagation()
    if (!composing) return
    // Keep WebKit's native input and candidate popup at xterm's cursor.
    if (!preview) {
      preview = document.createElement('span')
      preview.className = 'composition-view active'
      preview.setAttribute('aria-hidden', 'true')
      input.after(preview)
    }
    preview.style.left = input.style.left
    preview.style.top = input.style.top
    preview.style.lineHeight = input.style.height
    preview.style.fontFamily = term.options.fontFamily || ''
    preview.style.fontSize = term.options.fontSize + 'px'
    preview.textContent = event.data
  }, capture)
  container.addEventListener('compositionend', event => {
    const input = term.textarea
    if (!input || event.target !== input) return
    event.stopPropagation()
    // GTK can finish the preedit with an empty compositionend, then send
    // Process, insertFromComposition and a second end without a new start.
    if (!composing && !processKey) return
    endPreview()
    input.value = ''
    commit(event.data)
  }, capture)
  container.addEventListener('input', event => {
    const input = term.textarea
    if (!input || event.target !== input || !(event instanceof InputEvent)) return
    if (composing || event.isComposing) {
      event.stopPropagation()
      return
    }
    if (event.inputType !== 'insertText' && event.inputType !== 'insertFromComposition') return
    if (echo !== undefined && event.data === echo) {
      event.stopPropagation()
      input.value = ''
    } else if (processKey && event.data) {
      // Some input methods commit directly without a composition sequence.
      event.stopPropagation()
      processKey = false
      input.value = ''
      commit(event.data)
    }
  }, capture)
  container.addEventListener('blur', event => {
    if (event.target !== term.textarea) return
    clearEcho()
    endPreview()
  }, capture)
  return () => {
    listeners.abort()
    clearEcho()
    endPreview()
  }
}
