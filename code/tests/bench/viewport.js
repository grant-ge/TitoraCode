import { Terminal } from '@xterm/xterm'
import { terminalOutput } from '../../src/renderer/views/terminal/output'
import { backgroundGraceMs, terminalViewport } from '../../src/renderer/views/terminal/viewport'
import { reuseTerminalRows } from '../../src/renderer/views/terminal/rowUpdates'

const check = (value, message) => { if (!value) throw Error(message) }
const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
const mounted = () => document.querySelectorAll('.xterm').length

function create(size, reuseRows = true) {
  const host = document.createElement('div')
  host.style.cssText = 'display:none;width:800px;height:500px'
  document.body.append(host)
  const term = new Terminal({ allowProposedApi: true, cursorBlink: false, ...size })
  const sizes = []
  const view = terminalViewport(term, host, (cols, rows) => sizes.push([cols, rows]), reuseRows)
  let pending
  const counts = { frames: 0, acks: 0 }
  const sink = terminalOutput(term, () => !host.hidden && host.style.display !== 'none', count => {
    counts.acks++
    pending.units -= count
    check(pending.units >= 0, 'Excess ACK')
    if (!pending.units) {
      const done = pending.done
      pending = undefined
      done()
    }
  })
  return {
    term, view, sizes, host, counts,
    hide(release = true) {
      host.style.display = 'none'
      if (release) view.suspend()
    },
    write(data) {
      check(!pending, 'Overlapping frames')
      return new Promise(done => {
        pending = { units: data.length, done }
        counts.frames++
        view.beforeWrite(data)
        sink.push(data)
      })
    },
    async show(marker) {
      host.style.display = 'block'
      view.open()
      sink.flush()
      term.focus()
      for (let i = 0; i < 60; i++) {
        await frame()
        if (host.querySelector('.xterm-rows')?.textContent.includes(marker)) return
      }
      throw Error('Missing painted marker ' + marker)
    },
    close() {
      sink.dispose()
      view.dispose()
      check(!host.querySelector('.xterm'), 'Renderer retained')
      host.remove()
    },
  }
}

const log = Array.from({ length: 4000 }, (_, i) => '日志🌱 ' + i + '\r\n').join('')
async function load(tabs) {
  await Promise.all(tabs.map((tab, i) => tab.write(log + '\x1b[32msaved-' + i + '\x1b[0m\r\n')))
}

// Simulate restoring eight tabs with only the latest one visible. Compare
// terminal-owned elements; the empty host belongs to the React layout.
async function restore(eager) {
  const tabs = Array.from({ length: 8 }, () => create())
  if (eager) tabs.forEach(tab => tab.view.open())
  await tabs[7].show('')
  await load(tabs)
  await tabs[7].show('saved-7')
  const background = tabs.slice(0, 7)
  const elements = background.reduce((sum, tab) => sum + tab.host.querySelectorAll('*').length, 0)
  const lines = background.map(({ term }) => {
    const b = term.buffer.active
    return Array.from({ length: b.length }, (_, i) => b.getLine(i).translateToString(true)).join('\n')
  })
  const renderers = mounted()
  for (const tab of tabs) tab.close()
  return { elements, lines, renderers }
}

// Exercise native DOM semantics for cases outside xterm's simple row format.
async function rowFallbacks() {
  const element = document.createElement('div')
  element.innerHTML = '<div class="xterm-screen"><div class="xterm-rows" aria-hidden="true"><div></div></div></div>'
  const rows = element.querySelector('.xterm-rows')
  const row = rows.firstChild
  const term = { element, options: { screenReaderMode: true } }
  check(!reuseTerminalRows(term), 'Screen reader must keep native rows')
  term.options.screenReaderMode = false
  const restore = reuseTerminalRows(term)
  const cell = text => {
    const span = document.createElement('span')
    span.textContent = text
    return span
  }
  const original = cell('before')
  const text = original.firstChild
  row.replaceChildren(original, cell('tail'))
  row.replaceChildren(cell('after'), cell('tail'))
  check(text.data === 'after' && row.firstChild.firstChild === text, 'Lost text identity')
  for (const scenario of ['class', 'style', 'unknown', 'nested', 'attached', 'reader']) {
    const first = cell('next')
    const last = cell('tail')
    if (scenario === 'class') last.className = 'xterm-cursor'
    if (scenario === 'style') last.style.letterSpacing = '1px'
    if (scenario === 'unknown') last.dataset.extra = 'true'
    if (scenario === 'nested') last.appendChild(cell('decoration'))
    if (scenario === 'attached') document.createElement('div').appendChild(last)
    term.options.screenReaderMode = scenario === 'reader'
    const previous = row.firstChild
    row.replaceChildren(first, last)
    check(previous.textContent === 'after' && row.firstChild === first && row.lastChild === last,
      'Row fallback failed at ' + scenario)
    row.replaceChildren(cell('after'), cell('tail'))
  }
  term.options.screenReaderMode = false
  row.replaceChildren('string')
  check(row.firstChild.nodeType === Node.TEXT_NODE, 'String replacement failed')
  row.replaceChildren()
  check(!row.firstChild, 'Native clear failed')
  const custom = document.createElement('div')
  const handler = () => {}
  custom.replaceChildren = handler
  rows.appendChild(custom)
  await frame()
  row.remove()
  // Dispose before the queued resize mutation can run.
  restore()
  check(row.replaceChildren === Element.prototype.replaceChildren && custom.replaceChildren === handler,
    'Resize cleanup changed another owner')
}

// Use the real DOM renderer as the oracle. Measure insertions separately from
// the process footprint runs so MutationRecords cannot influence the latter.
async function compareRows() {
  const native = Element.prototype.replaceChildren
  const tabs = [create({}, false), create({}, true)]
  for (const tab of tabs) {
    await tab.show('')
    tab.term.blur()
  }
  const roots = tabs.map(tab => tab.host.querySelector('.xterm-rows'))
  const inserted = [0, 0]
  const observers = roots.map((root, i) => {
    const observer = new MutationObserver(changes => {
      for (const change of changes) {
        for (const node of change.addedNodes) if (node.nodeName === 'SPAN') inserted[i]++
      }
    })
    observer.observe(root, { childList: true, subtree: true })
    return observer
  })
  const verify = async label => {
    await frame()
    await frame()
    check(roots[0].innerHTML === roots[1].innerHTML, 'Different row markup at ' + label)
    const widths = roots.map(root => [...root.querySelectorAll('span')].map(span => span.getBoundingClientRect().width))
    check(widths[0].join() === widths[1].join(), 'Different glyph widths at ' + label)
  }
  async function paint(text, label) {
    await Promise.all(tabs.map(tab => tab.write(text)))
    await verify(label)
  }
  const line = n => '日志🌱 ' + n + ' cafe\u0301\r\n'
  // Change every line, including lines with a mix of wide and narrow glyphs.
  for (let n = 0; n < 16; n++) {
    await paint(Array.from({ length: 64 }, (_, i) => line(1000 + n * 64 + i)).join(''), n)
  }
  observers.forEach(observer => observer.disconnect())
  check(inserted[0] > 0 && inserted[1] < inserted[0] / 2, 'Expected fewer inserted spans: ' + inserted)
  await paint('\x1b[1;31mRED\x1b[0m\x1b[4m underline\x1b[0m', 'ANSI')
  for (const tab of tabs) check(tab.view.search.findNext('RED'), 'Missing color text')
  await verify('selection')
  for (const tab of tabs) {
    tab.term.clearSelection()
    tab.host.style.height = '650px'
    tab.view.fit()
  }
  await paint('\x1b[?1049h\x1b[2J\x1b[H新窗口🌱\x1b[2;4Hcursor', 'alternate')
  await paint('\x1b[?1049l\r\n' + dense, 'restore')
  const last = roots[1].lastElementChild
  check(last.replaceChildren !== native && roots[0].lastElementChild.replaceChildren === native, 'Wrong resize scope')
  check(Element.prototype.replaceChildren === native, 'Global DOM change')
  tabs.forEach(tab => tab.close())
  check(last.replaceChildren === native, 'Row adapter retained')
  return { native: inserted[0], reuse: inserted[1] }
}

// Count candidate spans before either path can reuse a cell. This probe
// intentionally stays out of the process footprint measurements.
async function compareScrolling() {
  const tabs = [create({}, false), create({}, true)]
  for (const tab of tabs) {
    await tab.show('')
    tab.term.blur()
  }
  await frame()
  await frame()
  const roots = tabs.map(tab => tab.host.querySelector('.xterm-rows'))
  const counts = [0, 0]
  const restore = []
  for (const [i, root] of roots.entries()) {
    for (const row of root.children) {
      const original = row.replaceChildren
      const descriptor = Object.getOwnPropertyDescriptor(row, 'replaceChildren')
      row.replaceChildren = function (...cells) {
        counts[i] += cells.length
        original.apply(this, cells)
      }
      restore.push(() => {
        if (descriptor) Object.defineProperty(row, 'replaceChildren', descriptor)
        else delete row.replaceChildren
      })
    }
  }
  const write = text => Promise.all(tabs.map(tab => tab.write(text)))
  const chunk = '日志🌱 cafe\u0301\r\n'.repeat(160)
  for (let i = 0; i < 24; i++) {
    await write(chunk + 'batch-' + i + '\r\n')
    check(tabs.every(t => bufferContains(t.term, 'batch-' + i)), 'Stale parser before paint')
    await frame()
  }
  for (let i = 0; i < 60 && !roots.every(r => r.textContent.includes('batch-23')); i++) await frame()
  check(roots[0].textContent.includes('batch-23') && roots[0].innerHTML === roots[1].innerHTML, 'Lost trailing paint')
  check(counts.every(n => n > 0), 'No candidate cells')
  check(counts[1] < counts[0], 'Expected fewer candidate cells during scrolling: ' + counts)
  restore.forEach(fn => fn())
  await write(chunk)
  await write(chunk)
  await write('\x1b[?2026hHOLD')
  await pause(70)
  await frame()
  for (const [i, tab] of tabs.entries()) {
    check(tab.term.modes.synchronizedOutputMode, 'Not in synchronized output ' + i)
    // Native xterm can paint here via its separate empty selection refresh.
    if (i === 1) check(!roots[i].textContent.includes('HOLD'), 'Paint inside synchronized output')
  }
  await write('\x1b[?2026l')
  await frame()
  await frame()
  check(roots.every(r => r.textContent.includes('HOLD')), 'Missing synchronized output')
  await write(Array.from({ length: 1500 }, (_, i) => 'scroll-' + i + '\r\n').join(''))
  for (const tab of tabs) tab.term.scrollToTop()
  await frame()
  await frame()
  const top = roots[1].firstChild.textContent
  await write('trim\r\n'.repeat(40))
  await frame()
  await frame()
  for (const [i, tab] of tabs.entries()) {
    const buffer = tab.term.buffer.active
    check(buffer.viewportY === 0 && buffer.baseY > tab.term.rows, 'Lost scrollback position')
    const expected = buffer.getLine(0).translateToString(true)
    check(expected && top !== expected && roots[i].firstChild.textContent === expected, 'Stale trimmed scrollback')
  }
  tabs.forEach(tab => tab.close())
  return { native: counts[0], scheduled: counts[1] }
}

async function revealAfterScroll() {
  const tab = create()
  await tab.show('')
  const rows = tab.host.querySelector('.xterm-rows')
  tab.hide()
  await frame()
  await frame()
  await tab.write(log + 'hidden-tail\r\n')
  await frame()
  await frame()
  check(bufferContains(tab.term, 'hidden-tail'), 'Hidden output not parsed')
  check(!rows.textContent.includes('hidden-tail'), 'Unexpected hidden repaint')
  tab.host.style.display = 'block'
  tab.view.open()
  check(rows.textContent.includes('hidden-tail'), 'Missing first visible screen')
  tab.hide()
  await frame()
  await frame()
  await tab.write(log + '\x1b[?2026hhidden-hold')
  await frame()
  await frame()
  tab.host.style.display = 'block'
  tab.view.open()
  check(!rows.textContent.includes('hidden-hold'), 'Reveal interrupted synchronized output')
  await tab.write('\x1b[?2026l')
  await tab.show('hidden-hold')
  tab.close()
}

export async function exercise() {
  await rowFallbacks()
  await revealAfterScroll()
  const candidateSpans = await compareScrolling()
  const insertedSpans = await compareRows()
  const before = await restore(true)
  const after = await restore(false)
  check(before.renderers === 8 && after.renderers === 1, 'Wrong renderer count on restore')
  check(before.elements > 0 && after.elements === 0, 'Background DOM retained')
  check(after.lines.every((line, i) => line === before.lines[i] && line.includes('saved-' + i)), 'Scrollback mismatch')
  const tabs = Array.from({ length: 8 }, () => create())
  await load(tabs)
  check(mounted() === 0 && tabs.every(t => !t.sizes.length), 'Background mount or resize')
  tabs[7].close()

  const query = tabs[6]
  let reply = ''
  query.term.onData(data => { reply += data })
  await query.write('\x1b')
  check(mounted() === 1 && !query.sizes.length, 'Split OSC preparation')
  await query.write(']10;?\x07')
  check(reply.includes(']10;rgb:'), 'Missing OSC response')
  query.close()

  const first = tabs[0]
  await first.write('\x1b[?1049h\x1b[31mALT\x1b[0m')
  check(!mounted(), 'CSI opened a renderer')
  await first.show('ALT')
  await first.write('\x1b[?1049l')
  await first.show('saved-0')
  check(first.view.search.findNext('日志🌱 3999'), 'Search missed background history')
  check(first.term.getSelection() === '日志🌱 3999', 'Wrong selection')
  await first.write('match match\r\n')
  check(first.view.search.findNext('match'), 'Expected two matches')
  const previousMatch = first.term.getSelectionPosition()
  const previousSearch = first.view.search
  const previousText = first.term.getSelection()
  const previousScroll = first.term.buffer.active.viewportY
  first.hide()
  check(!first.view.search, 'Background search retained')
  const second = tabs[1]
  await second.show('saved-1')
  await second.write('\x1b[?1049h\x1b[34msecond-alt\x1b[0m')
  await second.show('second-alt')
  second.hide()
  const scroll = tabs[3]
  await scroll.show('saved-3')
  scroll.term.scrollLines(-24)
  await frame()
  await frame()
  const top = scroll.term.buffer.active.viewportY
  const anchor = scroll.term.buffer.active.getLine(top).translateToString(true)
  check(top < scroll.term.buffer.active.baseY && anchor, 'Failed to scroll')
  scroll.hide()
  const third = tabs[2]
  await third.show('saved-2')
  third.hide()
  await third.show('saved-2')
  // Keep an active tab while the first two are reclaimed.
  await pause(backgroundGraceMs + 250)
  check(spans(first) === 0 && spans(second) === 0 && spans(third) > 0, 'Wrong display reclaimed')
  check(first.term.getSelection() === previousText, 'Selection lost while hidden')
  third.hide()
  check(!spans(scroll), 'Scrolled display not reclaimed')
  await scroll.show(anchor)
  check(scroll.term.buffer.active.viewportY === top, 'Lost scroll position')
  scroll.term.scrollToBottom()
  await frame()
  scroll.hide()
  await second.show('second-alt')
  await second.write('\x1b[?1049l')
  await second.show('saved-1')
  second.hide()
  await first.show('saved-0')
  check(first.term.getSelection() === previousText, 'Selection lost on return')
  check(first.term.buffer.active.viewportY === previousScroll, 'Viewport jumped')
  check(first.view.search === previousSearch && first.view.search.findNext('match'), 'Search failed to resume')
  check(first.term.getSelectionPosition().start.x === previousMatch.start.x + 6, 'Next repeated the first result')
  first.view.releaseSearch()
  check(first.view.search !== previousSearch, 'Closed search was retained')
  first.view.releaseSearch()
  first.hide()
  first.host.style.width = '600px'
  await first.show('saved-0')
  await frame()
  check(first.sizes.length === 2 && first.sizes[1][0] < first.sizes[0][0], 'Resize not applied once')

  for (let i = 1; i < 6; i++) {
    tabs[i - 1].hide()
    await tabs[i].show('saved-' + i)
    check(mounted() === Math.max(4, i + 1), 'Duplicate or missing renderer')
  }
  for (const tab of tabs.slice(0, 6)) tab.close()
  await frame()
  check(!mounted(), 'Terminal still attached')
  return { insertedSpans, candidateSpans, backgroundElements: { eager: before.elements, deferred: after.elements } }
}

const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const spans = tab => tab.host.querySelectorAll('.xterm-rows span').length
const dense = Array.from({ length: 72 }, (_, i) => '\x1b[3' + (i % 7 + 1) + 'mX').join('') + '\x1b[0m\r\n'

// Keep the browser open after this function returns. Only weak references
// and numeric counters should cross the boundary into the post-close probe.
let closed
let hidden = false
const trackVisibility = () => { hidden ||= document.hidden }
function snapshot(phase, counts, collect = window.sampleViewport) {
  check(!hidden && !document.hidden, 'Document hidden')
  return collect({
    phase, nodes: document.getElementsByTagName('*').length,
    renderers: mounted(), ...counts,
  })
}

function liveIndexes(refs) {
  return refs.flatMap((ref, index) => ref.deref() ? [index] : [])
}

export async function afterClose(phase) {
  const indexes = liveIndexes(closed.refs)
  await snapshot(phase, { ...closed.counts, bufferLines: 0, alive: indexes.length, indexes })
}

function bufferContains(term, marker) {
  const b = term.buffer.active
  return b.getLine(b.baseY + b.cursorY - 1)?.translateToString(true).includes(marker)
}

export async function profile({ mode, rounds, interval, idleSeconds }, collect) {
  hidden = document.hidden
  document.addEventListener('visibilitychange', trackVisibility)
  const parser = mode === 'parser'
  const size = {}
  if (parser) {
    // Match FitAddon dimensions without opening any of the measured terminals.
    const probe = create()
    await probe.show('')
    Object.assign(size, { cols: probe.term.cols, rows: probe.term.rows })
    probe.close()
  }
  const tabs = Array.from({ length: 8 }, () => create(size))
  const release = mode !== 'retain'
  const front = tabs.at(-1)
  for (const [i, tab] of tabs.entries()) {
    if (!parser) await tab.show('')
    else if (tab === front) tab.host.style.display = 'block' // same output slice size
    await tab.write(dense.repeat(32) + 'tab-' + i + '\r\n')
    if (!parser) {
      await tab.show('tab-' + i)
      check(spans(tab) > 500, 'Fixture did not paint')
      if (tab !== front) tab.hide(release)
    }
    tab.counts.frames = tab.counts.acks = 0
  }
  await pause(backgroundGraceMs + 250)
  const cells = tabs.slice(0, -1).reduce((n, tab) => n + spans(tab), 0)
  check(release ? cells === 0 : cells > 3500, 'Unexpected background cells ' + cells)
  const lines = Array.from({ length: 3000 }, (_, i) => '日志🌱 ' + i + '\r\n').join('')
  const counts = () => ({
    frames: tabs.reduce((n, tab) => n + tab.counts.frames, 0),
    acks: tabs.reduce((n, tab) => n + tab.counts.acks, 0),
  })
  const sample = phase => snapshot(phase, {
    ...counts(), bufferLines: tabs.reduce((n, tab) => n + tab.term.buffer.active.length, 0),
  }, collect)
  await sample('start')
  for (let n = 1; n <= rounds; n++) {
    const start = performance.now()
    const marker = 'done-' + (800000 + n)
    await Promise.all([front.write(lines + marker + '\r\n'), tabs[0].write(lines + 'bg-' + marker + '\r\n')])
    if (mode === 'switch') {
      front.hide()
      await tabs[0].show('bg-' + marker)
      tabs[0].hide()
      await front.show(marker)
    } else {
      await frame()
      await frame()
    }
    check(bufferContains(front.term, marker) && bufferContains(tabs[0].term, 'bg-' + marker), 'Wrong buffer ' + n)
    if (!parser) check(front.host.querySelector('.xterm-rows').textContent.includes(marker), 'Missing paint ' + n)
    await pause(Math.max(0, interval - (performance.now() - start)))
    await sample(String(n))
  }
  for (let s = 5; s <= idleSeconds; s += 5) {
    await pause(5000)
    await sample('idle-' + s)
  }
  if (!parser) {
    front.hide(release)
    await tabs[0].show('bg-done-' + (800000 + rounds))
  }
  const { cols, rows } = front.term
  closed = { refs: tabs.map(tab => new WeakRef(tab.term)), counts: counts() }
  for (const tab of tabs) tab.close()
  return { backgroundSpans: cells, cols, rows }
}

// Reuse a single WebContent process across three accelerated switch runs.
// Keep weak references to earlier groups so one surviving tab per group
// can be distinguished from a single tab retained by the current page.
const cycles = []
export async function switchCycle(rounds) {
  check(cycles.length < 3 && !mounted(), 'Unexpected switch cycle')
  await profile({ mode: 'switch', rounds, interval: 0, idleSeconds: 0 }, () => {})
  check(!mounted() && closed.counts.frames === rounds * 2 && closed.counts.acks === rounds * 2, 'Incomplete cycle')
  cycles.push(closed.refs)
}

export function cycleSurvivors() {
  return cycles.map(liveIndexes)
}

// Independent of the footprint benchmark. Follow objects from repeated
// open/search/hide/close cycles without keeping the objects alive ourselves.
const retired = []
let live
function track(tab) {
  const search = tab.view.search
  check(search.findNext('saved'), 'Lifecycle search failed')
  retired.push({
    term: new WeakRef(tab.term),
    host: new WeakRef(tab.host),
    root: new WeakRef(tab.term.element),
    row: new WeakRef(tab.host.querySelector('.xterm-rows > div')),
    cell: new WeakRef(tab.host.querySelector('.xterm-rows span')),
    search: new WeakRef(search),
  })
}

export async function lifecycle() {
  check(!mounted() && !live, 'Lifecycle fixture not empty')
  for (let i = 0; i < 12; i++) {
    const tabs = Array.from({ length: 4 }, () => create())
    await load(tabs)
    for (const [index, tab] of tabs.entries()) {
      await tab.show('saved-' + index)
      track(tab)
      if (index % 2 === 0) tab.view.releaseSearch()
      tab.hide()
    }
    // Close during the grace period, including selected matches and one
    // active terminal. Keep one terminal as a positive control until GC.
    await tabs[0].show('saved-0')
    if (i === 11) live = tabs.shift()
    for (const tab of tabs) tab.close()
    check(mounted() === Number(Boolean(live)), 'Unexpected terminal after close')
  }
  await frame()
  await frame()
}

export function survivors(closeLast) {
  const remaining = {}
  for (const key of ['term', 'host', 'root', 'row', 'cell', 'search']) {
    remaining[key] = retired.filter(refs => refs[key].deref() !== undefined).length
  }
  if (closeLast) {
    check(live && mounted() === 1 && retired.some(refs => refs.term.deref() === live.term), 'Lost control terminal')
    live.close()
    live = undefined
  }
  check(!mounted(), 'Terminal still attached')
  return remaining
}
