import { fitsImagePreview } from './image-preview'
import { constants, type Dir, type Dirent } from 'fs'
import { open, opendir, realpath, stat } from 'fs/promises'
import { homedir } from 'os'
import { extname, join, relative, resolve, isAbsolute, sep } from 'path'

async function workspacePath(path: string) {
  function check(candidate: string) {
    const rel = relative(homedir(), candidate)
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep)) throw new Error('outside workspace')
  }
  check(resolve(path))
  const real = await realpath(path)
  check(real)
  return real
}

const PAGE_SIZE = 500
type Cursor = { dir?: Dir; ahead?: Dirent; path: string; busy: boolean; closed: boolean; timer?: NodeJS.Timeout }
const cursors = new Map<string, Cursor>()

export function closeDirectory(id: string) {
  const cursor = cursors.get(id)
  if (!cursor) return
  cursors.delete(id)
  cursor.closed = true
  clearTimeout(cursor.timer)
  if (cursor.dir && !cursor.busy) void cursor.dir.close().catch(() => {})
}

export function closeDirectories() {
  for (const id of cursors.keys()) closeDirectory(id)
}

export async function directoryPage(id: string, path?: string) {
  const entries: { name: string; path: string; isDirectory: boolean }[] = []
  let cursor = cursors.get(id)
  if (path !== undefined) {
    if (cursor || cursors.size >= 64 || typeof id !== 'string' || id.length > 64) throw new Error('directory unavailable')
    cursor = { path, busy: false, closed: false }
    cursors.set(id, cursor)
  }
  if (!cursor || cursor.busy) throw new Error('directory expired')
  cursor.busy = true
  clearTimeout(cursor.timer)
  try {
    if (path !== undefined) cursor.dir = await opendir(await workspacePath(path))
    const dir = cursor.dir!
    // Also bound the work for directories consisting entirely of hidden files.
    for (let scanned = 0; scanned < 4096 && entries.length < PAGE_SIZE && !cursor.closed; scanned++) {
      const entry = cursor.ahead ?? await dir.read()
      cursor.ahead = undefined
      if (!entry) {
        closeDirectory(id)
        break
      }
      if (!entry.name.startsWith('.')) entries.push({
        name: entry.name, path: join(cursor.path, entry.name), isDirectory: entry.isDirectory(),
      })
    }
    if (!cursor.closed) {
      cursor.ahead = await dir.read() ?? undefined
      if (!cursor.ahead) closeDirectory(id)
    }
    entries.sort((a, b) => Number(b.isDirectory) - Number(a.isDirectory) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    return { entries, more: !cursor.closed }
  } catch (error) {
    closeDirectory(id)
    throw error
  } finally {
    cursor.busy = false
    if (cursor.closed) await cursor.dir?.close().catch(() => {})
    else cursor.timer = setTimeout(() => closeDirectory(id), 120_000).unref()
  }
}

const imageTypes: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  bmp: 'image/bmp', ico: 'image/x-icon', gif: 'image/gif', svg: 'image/svg+xml',
}
const binary = new Set('docx doc xlsx xls pptx ppt pdf zip tar gz rar 7z dmg exe dll dylib so woff woff2 ttf otf mp3 mp4 wav avi mov mkv'.split(' '))
export type Preview = { kind: 'text'; text: string; next: number | null } | { kind: 'image'; bytes: Uint8Array; mime: string } |
  { kind: 'binary' | 'tooLarge' | 'unavailable' }

export async function readPreview(path: string, signal?: AbortSignal, offset = 0): Promise<Preview> {
  let file
  try {
    const real = await workspacePath(path)
    if (!(await stat(real)).isFile()) return { kind: 'unavailable' }
    file = await open(real, constants.O_RDONLY | (constants.O_NONBLOCK || 0))
    const info = await file.stat()
    signal?.throwIfAborted()
    if (!info.isFile() || !Number.isSafeInteger(offset) || offset < 0 || offset > info.size) return { kind: 'unavailable' }
    const ext = extname(real).slice(1).toLowerCase()
    if (binary.has(ext)) return { kind: 'binary' }
    const mime = Object.hasOwn(imageTypes, ext) ? imageTypes[ext] : undefined
    const limit = mime ? 10 * 1024 * 1024 : 64 * 1024
    if (mime && info.size > limit) return { kind: 'tooLarge' }
    const buffer = Buffer.alloc(Math.min(info.size - offset, limit + (mime ? 0 : 1)))
    let pos = 0
    while (pos < buffer.length) {
      signal?.throwIfAborted()
      const { bytesRead } = await file.read(buffer, pos, Math.min(65536, buffer.length - pos), offset + pos)
      if (!bytesRead) break
      pos += bytesRead
    }
    const bytes = buffer.subarray(0, pos)
    if (mime) return fitsImagePreview(bytes, ext) ? { kind: 'image', bytes, mime } : { kind: 'tooLarge' }
    if (bytes.includes(0)) return { kind: 'binary' }
    let end = Math.min(bytes.length, limit)
    let start = 0
    for (let lines = 0; start < end; lines++) {
      const newline = bytes.indexOf(10, start)
      if ((newline < 0 ? end : newline) - start > 16384) { end = start + 16384; break }
      if (newline < 0 || newline >= end) break
      start = newline + 1
      if (lines === 1999) { end = start; break }
    }
    // Leave an incomplete UTF-8 character for the next page.
    while (end > 0 && end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--
    if (end === 0 && bytes.length) end = Math.min(bytes.length, limit)
    const next = end > 0 && offset + end < info.size ? offset + end : null
    return { kind: 'text', text: bytes.toString('utf8', 0, end), next }
  } catch {
    return { kind: 'unavailable' }
  } finally {
    await file?.close()
  }
}
