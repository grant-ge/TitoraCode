const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

function meter() {
  const dir = mkdtempSync(join(tmpdir(), 'titora-meter-'))
  const binary = join(dir, 'meter')
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }))
  execFileSync('clang', ['-Wall', '-Wextra', '-Werror', join(__dirname, 'processes.c'), '-o', binary])
  function read(engine, pid) {
    const text = execFileSync(binary, [engine, String(pid)], { encoding: 'utf8', timeout: 3000 })
    const rows = text.trim().split('\n').map(line => {
      const [id, role, start, footprint, rss, cpu, wakeups, parent, fds] = line.split(' ')
      return { pid: +id, role, start, footprint: +footprint, rss: +rss, cpu: +cpu, wakeups: +wakeups, parent: +parent, fds: +fds }
    })
    if (rows[0].pid !== Number(pid) || !rows.every(row => row.footprint > 0 && row.rss > 0)) {
      throw Error('Incomplete process metrics')
    }
    if (engine === 'tauri' || engine === 'soak') {
      for (const role of ['web', 'net', 'gpu']) {
        if (!rows.some(row => row.role === role)) throw Error('Missing WebKit process: ' + role)
      }
    }
    return rows
  }
  function snapshot(pid, mode, phase) {
    try {
      return read('soak', pid)
    } catch (error) {
      // A short-lived helper can exit between enumeration and proc_pidinfo.
      // Retry the entire snapshot once, never merge partial readings.
      if (![5, 6, 7].includes(error.status)) throw error
      console.warn(mode, 'Repeating process snapshot at', phase)
      return read('soak', pid)
    }
  }
  return { binary, read, snapshot }
}

function total(rows, field) {
  return rows.reduce((sum, row) => sum + row[field], 0)
}

module.exports = { meter, total }
