// macOS only. Read numeric metrics for this smoke app and its direct process
// tree plus the WebKit services assigned to this app. Never capture arguments, environment, or socket destinations.
function measure({ rss, fds }) {
  if (!rss || !fds) throw Error('Empty resource sample')
  return { rss, fds }
}

function median(values) {
  return values.sort((a, b) => a - b)[Math.floor(values.length / 2)]
}

const { total } = require('./processes.cjs')

module.exports = (lines, metrics, owner, projects = false) => {
  const samples = { on: [], off: [] }
  let error
  let activePids = []
  let identities
  lines.on('line', line => {
    const match = /^STEP sample (\d+) (on|off) (\d+)$/.exec(line)
    if (!match || error) return
    try {
      const [, cycle, phase, pid] = match
      const rows = samples[phase]
      if (rows.length + 1 !== Number(cycle)) throw Error('Missing sample ' + line)
      if (Number(pid) !== owner) throw Error('Unexpected workspace PID')
      const processes = metrics.read('soak', owner)
      const webkit = processes.filter(p => ['web', 'net', 'gpu'].includes(p.role))
      const tree = { footprint: total(processes, 'footprint'), count: processes.length }
      const web = { footprint: total(webkit, 'footprint'), count: webkit.length }
      if (projects) {
        for (const role of ['web', 'net', 'gpu']) {
          web[role + 'KiB'] = total(webkit.filter(p => p.role === role), 'footprint')
        }
      }
      const host = measure(processes[0])
      const shells = processes.filter(p => p.role === 'shell')
      if (shells.length !== (projects && phase === 'on' ? 2 : 0)) throw Error('Unexpected shell count')
      if (projects && phase === 'on') {
        const keys = shells.map(p => p.pid + '/' + p.start).sort().join()
        identities ??= keys
        if (keys !== identities) throw Error('Shell replaced during soak')
      }
      const guards = processes.filter(p => p.parent === owner && p.role !== 'shell')
      const cores = processes.filter(p => guards.some(g => g.pid === p.parent))
      const expected = Number(phase === 'on')
      if (guards.length !== expected || cores.length !== expected) {
        throw Error(line + ' unexpected children ' + JSON.stringify({ guards, cores }))
      }
      if (expected) {
        activePids = [...guards, ...cores].map(p => p.pid)
      } else {
        for (const child of activePids) {
          try {
            process.kill(Number(child), 0)
          } catch (e) {
            if (e.code === 'ESRCH') continue
            throw e
          }
          throw Error('Process survived disconnect ' + child)
        }
      }
      const row = { host, tree, web, ...(expected ? { guard: measure(guards[0]), core: measure(cores[0]) } : {}) }
      rows.push(row)
      if (rows.length === 1 || rows.length % 10 === 0) console.log(line, JSON.stringify(row))
    } catch (e) {
      error = e
      console.error(e)
    }
  })
  return () => {
    if (error) throw error
    if (!samples.off.length || (projects ? samples.on.length < 2 || samples.off.length !== 2 : samples.on.length !== samples.off.length)) throw Error('Incomplete soak')
    console.log('Completed cycles', samples.on.length)
    if (projects) console.log('Closed and settled', JSON.stringify(samples.off))
    const growth = []
    for (const [phase, rows] of Object.entries(samples)) {
      for (const proc of Object.keys(rows[0])) {
        for (const metric of Object.keys(rows[0][proc])) {
          const values = rows.map(row => row[proc][metric])
          const first = median(values.length >= 13 ? values.slice(3, 8) : values.slice(0, 5))
          const last = median(values.slice(-5))
          const memory = ['rss', 'footprint'].includes(metric) || metric.endsWith('KiB')
          const name = [phase, proc, memory && !metric.endsWith('KiB') ? metric + 'KiB' : metric].join('.')
          console.log(name, { first, last, max: Math.max(...values) })
          if (values.length >= 13 && last - first > (memory ? 32 * 1024 : metric === 'count' ? 2 : 8)) {
            growth.push(name)
          }
        }
      }
    }
    if (growth.length) throw Error('Resource growth ' + growth.join(', '))
  }
}
