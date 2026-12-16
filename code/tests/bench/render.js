// Compiled only by render.cjs, before React attaches its PTY subscriptions.
import { Terminal } from '@xterm/xterm'
import { limitRefresh } from './refresh-limit'
import { terminalOutput } from '../../src/renderer/views/terminal/output'

const { pty } = window.api
const [mode, count, period, idle, refresh, probe, stage] = window.testLoad.split(':')
const parserOnly = mode === 'parser' || stage === 'parser'
const interactive = probe === 'echo'
const terminals = new WeakMap()
let echoStart = 0
let echoMs = 0
let front = 0
let smallFrames = 0
const paced = mode === 'paced'
const timed = paced || mode === 'burst'
let checked = 0
window.installRefreshPolicy = (term, active, install) => {
  const limit = ['limit', 'combined'].includes(refresh) ? limitRefresh(term, active) : undefined
  const selection = ['selection', 'combined', 'reveal'].includes(refresh)
    ? install(term, refresh === 'reveal' ? active : () => true)
    : undefined
  const core = term._core
  if (Object.hasOwn(core, 'refresh') !== Boolean(limit) ||
      Object.hasOwn(core._renderService, 'handleSelectionChanged') !== !['native', 'limit'].includes(refresh)) {
    throw Error('Wrong refresh policy ' + refresh)
  }
  checked++
  return {
    limit,
    reveal() { selection?.reveal() },
    dispose() {
      limit?.dispose()
      selection?.dispose()
    },
  }
}
const idleSeconds = Number(idle || 0)
const replay = ['fixed', 'switch', 'cold'].includes(mode)
const cold = mode === 'pinned' || mode === 'cold'
const fixed = mode === 'fixed' || cold || stage === 'fixed' || stage === 'parser'
const rounds = Number(count)
let submitted = 0
let first = 0
let last = 0
let visible = 0
let renders = 0
let refreshedRows = 0
const open = Terminal.prototype.open
Terminal.prototype.open = function (parent) {
  open.call(this, parent)
  terminals.set(parent, this)
  this.onRender(({ start, end }) => {
    renders++
    refreshedRows += end - start + 1
  })
}
const interval = Number(period)
// Leave time for the process snapshot before sending the next marker.
const sampleWindow = 200
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const frame = () => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(Error('No visible frame')), 3000)
  requestAnimationFrame(() => {
    clearTimeout(timer)
    resolve()
  })
})
const tabs = () => [...document.querySelectorAll('[data-testid="terminal-tab"]')]
const views = () => [...document.querySelectorAll('[data-testid="terminal-viewport"]')]
  .map(container => container.querySelector('.xterm-rows'))
function verify(state, round) {
  if (state.mismatch || state.received !== state.expected.length || state.parsed !== state.received) {
    throw Error('Output mismatch at round ' + round + ' expected=' + state.expected.length +
      ' actual=' + state.received + ' parsed=' + state.parsed + ' diff=' + state.mismatch)
  }
}

const records = new Map()
const subscribe = pty.subscribe
const consumed = pty.consumed

pty.consumed = (id, token, length) => {
  const state = records.get(id)
  if (state?.token === token) {
    state.parsed += length
    state.acks++
    if (state.replaying) return
  }
  consumed(id, token, length)
}

pty.subscribe = (id, token, render) => {
  const state = { token, received: 0, parsed: 0, acks: 0, frames: 0, expected: '', mismatch: false }
  records.set(id, state)
  const term = parserOnly ? new Terminal({ cols: 100, rows: 30 }) : null
  const ack = n => pty.consumed(id, token, n)
  const sink = term && terminalOutput(term, () => state.active, ack)
  state.term = term
  const accept = data => {
    if (!state.expected && !state.ready) {
      state.tail = ((state.tail || '') + data).slice(-32)
      state.ready = state.tail.includes('setup-777')
    }
    if (!state.mismatch && state.expected && !state.expected.startsWith(data, state.received)) {
      let i = 0
      while (i < data.length && data[i] === state.expected[state.received + i]) i++
      state.mismatch = [state.received, i, data.charCodeAt(i), state.expected.charCodeAt(state.received + i)].join('/')
    }
    if (timed && state.expected && !state.echoSent) {
      last = Math.ceil(performance.now() - submitted)
      if (!state.received) first = Math.max(first, last)
    }
    state.received += data.length
    state.frames++
    if (stage === 'small' && state.expected && !state.echoSent && data.length <= 330) smallFrames++
    if (mode === 'ipc') ack(data.length)
    else if (sink) sink.push(data)
    else render(data)
    if (state.echo && !state.echoSent && state.received === state.expected.length) {
      // Feed actual xterm input before the last output frame finishes
      // parsing. The PTY has kernel echo disabled, so the producer must
      // receive this exact token before it can be visible.
      state.echoSent = true
      state.expected += state.echo + '\r\n'
      echoStart = performance.now()
      const parent = document.querySelector('[data-testid="terminal-viewport"]')
      terminals.get(parent).input(state.echo + '\r')
    }
  }
  state.replay = (end = state.expected.length) => {
    state.replaying = true
    accept(state.expected.slice(state.received, end))
  }
  const off = subscribe(id, token, data => {
    if (state.replaying) throw Error('Unexpected shell data during replay')
    accept(data)
  })
  return () => {
    if (records.get(id) === state) records.delete(id)
    sink?.dispose()
    term?.dispose()
    state.term = null
    state.replay = null
    off()
  }
}

window.benchWorkspace = async (cwd, _, step) => {
  const sessions = await pty.sessions()
  if (!sessions.length) {
    for (let i = 0; i < 2; i++) {
      if (!(await pty.create({ cwd })).id) throw Error('Cannot create benchmark shell')
    }
    location.reload()
    return
  }

  let hidden = false
  const checkVisibility = () => {
    if (hidden || document.hidden) throw Error('Occluded window invalidates foreground run')
  }
  const wait = async (ready, label) => {
    const deadline = performance.now() + 8000
    while (!ready()) {
      if (hidden) throw Error('Occluded window invalidates foreground run')
      if (performance.now() > deadline) throw Error('Timeout ' + label + ' visible=' + !document.hidden)
      await pause(10)
    }
  }
  await wait(() => !document.hidden && tabs().length === 2 && records.size === 2, 'visible workspace')
  document.addEventListener('visibilitychange', () => { if (document.hidden) hidden = true })
  let sequence = 0
  const sample = (phase, frames = 0, acks = 0) => {
    checkVisibility()
    const nodes = document.getElementsByTagName('*').length
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('No sample confirmation at ' + phase)), 8000)
      window.testSampleAck = received => {
        clearTimeout(timeout)
        if (received !== id) reject(Error('Unexpected sample confirmation'))
        else resolve()
      }
      const buffers = [...document.querySelectorAll('[data-testid="terminal-viewport"]')]
      const bufferLines = buffers.reduce((total, el, i) => {
        const term = states[i]?.term ?? terminals.get(el)
        return total + (term?.buffer.active.length ?? 0)
      }, 0)
      const fields = [phase, frames, acks, nodes, renders, refreshedRows, bufferLines]
      if (timed) fields.push(first, last, visible)
      if (interactive) fields.push(echoMs, front)
      if (stage === 'small') fields.push(smallFrames)
      step(fields.join(' '))
    })
  }
  const states = sessions.map(s => records.get(s.id))
  if (states.length !== 2 || states.some(s => !s)) throw Error('Unexpected PTY inventory')
  // Disable PTY newline translation only for these two throwaway shells.
  // Generate the fixed batch before sampling, then use the shell builtin.
  // A separate awk process per round can outlive the last byte of its PTY
  // output. Command substitution strips the final LF, restored by printf.
  const setup = mode === 'burst'
    ? 'stty -echo -opost; "$HOME/burst"' + (stage === 'small' ? ' --small' : '') + '; exit\r'
    : 'stty -echo -opost; ' +
    "batch=$(awk 'BEGIN {ORS=\"\\r\\n\";for(i=0;i<3000;i++) print \"日志🌱\",i}'); " +
    "echo setup-$((111*7)); while read marker; do printf '%s\\n%s\\r\\n' \"$batch\" \"$marker\"; done\r"
  for (const { id } of sessions) pty.write(id, setup)
  const lines = Array.from({ length: 3000 }, (_, i) => '日志🌱 ' + i + '\r\n').join('')
  await wait(() => states.every(s => s.ready && s.parsed === s.received), 'shell setup')
  for (const state of states) {
    state.frames = 0
    state.acks = 0
  }
  // Fit both displayed terminals before measuring. On macOS the initial
  // resize can interrupt /bin/sh's builtin printf mid-write (SIGWINCH).
  // Keep the lazy renderer in the explicit cold/pinned scenarios.
  const fitBoth = mode === 'fixed' || mode === 'switch' || mode === 'view' || timed
  if (fitBoth) {
    for (const i of [1, 0]) {
      tabs()[i].click()
      await wait(() => views()[i]?.offsetHeight, 'initial layout')
      await frame()
    }
  }
  const selected = views().findIndex(view => view?.offsetHeight)
  if (selected < 0) throw Error('Missing active renderer')
  if (checked < (fitBoth ? 2 : 1)) throw Error('Missing refresh policy verification')
  if (cold && views().filter(Boolean).length !== 1) throw Error('Unexpected background renderer')
  if (stage === 'parser') {
    // Keep the same layout and scrollback capacity, but never open these parsers.
    const containers = document.querySelectorAll('[data-testid="terminal-viewport"]')
    for (const [i, state] of states.entries()) {
      const { cols, rows } = terminals.get(containers[i])
      state.term.resize(cols, rows)
    }
  }
  renders = refreshedRows = 0
  await sample('start')
  await pause(300)
  for (let n = 1; n <= rounds; n++) {
    checkVisibility()
    if (interactive) {
      tabs()[0].click()
      await wait(() => views()[0]?.offsetHeight, 'active echo tab')
      await frame()
    }
    const start = performance.now()
    submitted = start
    first = last = visible = 0
    for (const [i, s] of sessions.entries()) {
      const state = states[i]
      const marker = 'done-' + (800000 + n * 2 + i)
      if (state.parsed !== state.received) throw Error('Outstanding ACK at start of round ' + n)
      Object.assign(state, { marker, expected: lines + marker + '\r\n', received: 0, parsed: 0, active: i === 0 })
      if (interactive && !i) Object.assign(state, { echo: '!input-' + n + '!', echoSent: false })
      if (replay) state.replay()
      else if (!paced) pty.write(s.id, marker + '\r')
    }
    // Preserve the one-outstanding-frame contract. Always split on CRLF
    // so each policy sees eight identical frames, even if timers run late.
    if (paced) {
      if (!fixed) tabs()[0].click()
      await wait(() => views()[0]?.offsetHeight, 'active replay tab')
      let end = 0
      for (let part = 1; part <= 8; part++) {
        const sent = performance.now()
        for (let i = 0; i < 375; i++) end = lines.indexOf('\n', end) + 1
        for (const state of states) state.replay(part < 8 ? end : undefined)
        if (part < 8) {
          await pause(Math.max(0, 8 - (performance.now() - sent)))
          await wait(() => states.every(s => s.parsed === s.received), 'replay ACK')
        }
      }
    }
    for (const [i, state] of states.entries()) {
      states.forEach((s, k) => { s.active = i === k })
      // The first replay tab is already active. Re-selecting it here would
      // force a focus flush and hide the latency of the trailing repaint.
      if (!fixed && !((paced || interactive) && i === 0)) tabs()[i].click()
      if (state.echo) {
        do {
          await frame()
          if (performance.now() - start > 8000) throw Error('Input echo timeout at round ' + n)
        } while (!state.echoSent || !views()[i]?.textContent.includes(state.echo))
        echoMs = Math.ceil(performance.now() - echoStart)
      }
      await wait(() => state.mismatch || state.parsed >= state.expected.length, 'parse ' + n)
      verify(state, n)
      if (state.term) {
        const b = state.term.buffer.active
        if (b.getLine(b.baseY + b.cursorY - 1).translateToString(true) !== state.marker) throw Error('Parser mismatch')
      }
      if (!parserOnly && (fixed ? i === selected : mode === 'view' || timed || mode === 'switch')) {
        await wait(() => views()[i]?.offsetHeight && views()[i].textContent.includes(state.marker), 'visible marker ' + n)
      }
      await frame()
      if (interactive && i === 0) front = Math.ceil(performance.now() - start)
    }
    visible = Math.ceil(performance.now() - start)
    await pause(Math.max(30, interval - (performance.now() - start) - sampleWindow))
    for (const state of states) verify(state, n)
    if (cold && views().filter(Boolean).length !== 1) throw Error('Background terminal opened early')
    await sample(n, states[0].frames + states[1].frames, states[0].acks + states[1].acks)
    await pause(Math.max(0, interval - (performance.now() - start)))
  }
  const checkpoint = phase => {
    for (const state of states) verify(state, rounds)
    return sample(phase, states[0].frames + states[1].frames, states[0].acks + states[1].acks)
  }
  for (let s = 5; s <= idleSeconds; s += 5) {
    await pause(5000)
    await frame()
    await checkpoint('idle-' + s)
  }
  if (fixed && !parserOnly) {
    const other = 1 - selected
    tabs()[other].click()
    await wait(() => views()[other]?.offsetHeight && views()[other].textContent.includes(states[other].marker), 'background catch-up')
    await frame()
  }
  for (let i = 1; i >= 0; i--) {
    const close = tabs()[i].querySelector('.terminal-tab-close')
    close.click()
    await wait(() => close.dataset.pending === 'true', 'confirmation')
    close.click()
    await wait(() => records.size === i && views().length === i, 'dispose')
  }
  for (const state of states) verify(state, rounds)
  if ((await pty.sessions()).length) throw Error('Leaked session')
  await pause(750)
  await checkpoint('closed')
  for (let s = 5; s < idleSeconds; s += 5) {
    await pause(5000)
    await checkpoint('closed-' + s)
  }
  await pause(5000)
  await checkpoint('settled')
  await pause(1500)
  checkVisibility()
  step('done')
}
