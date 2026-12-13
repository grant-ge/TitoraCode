import { randomUUID } from 'crypto'
import { mkdir, open, readdir, stat, unlink, writeFile } from 'fs/promises'
import { join } from 'path'

export async function readTail(path: string, limit = 256 * 1024) {
  const file = await open(path, 'r')
  try {
    const { size } = await file.stat()
    const offset = Math.max(0, size - limit)
    const buf = Buffer.allocUnsafe(size - offset)
    const { bytesRead } = await file.read(buf, 0, buf.length, offset)
    const data = buf.subarray(0, bytesRead)
    const start = offset ? data.indexOf(10) + 1 : 0
    const content = offset && !start ? '' : data.toString('utf8', start)
    return { content, bytes: bytesRead, truncated: offset > 0 }
  } finally { await file.close() }
}

export class PasteStore {
  private queue = Promise.resolve()
  constructor(private dir: string, private limit = 256 * 1024 * 1024) {}

  private enqueue<T>(task: () => Promise<T>) {
    const next = this.queue.then(task)
    this.queue = next.then(() => {}, () => {})
    return next
  }

  cleanup() { return this.enqueue(() => this.scan()) }

  save(buffer: ArrayBuffer) {
    if (!(buffer instanceof ArrayBuffer) || buffer.byteLength > 50 * 1024 * 1024) throw new Error('Invalid image (max 50MB)')
    return this.enqueue(async () => {
      if (await this.scan() + buffer.byteLength > this.limit) throw new Error('Paste storage limit reached')
      const path = join(this.dir, `paste-${randomUUID()}.png`)
      await writeFile(path, Buffer.from(buffer), { mode: 0o600, flag: 'wx' })
      return path
    })
  }

  private async scan() {
    await mkdir(this.dir, { recursive: true })
    let used = 0
    const expiry = Date.now() - 7 * 86400000
    for (const entry of await readdir(this.dir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^paste-[a-f0-9-]+\.png$/i.test(entry.name)) continue
      const path = join(this.dir, entry.name)
      const info = await stat(path)
      if (info.mtimeMs < expiry) await unlink(path)
      else used += info.size
    }
    return used
  }
}
