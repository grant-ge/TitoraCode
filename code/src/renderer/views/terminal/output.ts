import type { Terminal } from '@xterm/xterm'

const foreground = 32 * 1024
const background = 24 * 1024
const batchMs = 4

// Rust delivers only one frame at a time. Parse it in bounded slices, but
// acknowledge it together unless input or activation needs an early flush.
// Only small background messages get a short batching window.
export function terminalOutput(
  term: Pick<Terminal, 'write'>,
  active: () => boolean,
  consumed: (count: number) => void,
) {
  let pending = ''
  let writing = false
  let disposed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let parsed = 0

  function flush() {
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    if (disposed || !parsed) return
    const units = parsed
    parsed = 0
    consumed(units)
  }

  function drain() {
    if (disposed || writing || !pending) return
    const limit = active() ? foreground : background
    let count = document.hidden ? pending.length : Math.min(pending.length, limit)
    // Each incoming frame is valid UTF-16. Keep surrogate pairs together.
    if (count < pending.length && (pending.charCodeAt(count) & 0xfc00) === 0xdc00) count--
    const endOfFrame = count === pending.length
    const chunk = pending.slice(0, count)
    pending = pending.slice(count)
    writing = true
    term.write(chunk, () => {
      if (disposed) return
      parsed += count
      if (document.hidden) flush()
      else if (endOfFrame) {
        if (active() || parsed >= background) flush()
        else timer ??= setTimeout(flush, batchMs)
      }
      writing = false
      if (pending) queueMicrotask(drain)
    })
  }

  return {
    push(data: string) {
      if (disposed) return
      pending += data
      drain()
    },
    flush,
    dispose() {
      disposed = true
      pending = ''
      parsed = 0
      clearTimeout(timer)
    },
  }
}
