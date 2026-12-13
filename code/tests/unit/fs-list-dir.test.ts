import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdirSync, writeFileSync, symlinkSync, rmSync, mkdtempSync, realpathSync } from 'fs'
import { join } from 'path'
import { homedir, tmpdir } from 'os'

import { closeDirectory, directoryPage, readPreview } from '@main/workspace-files'
import { randomUUID } from 'crypto'

// Use the same native path form as fs.promises.realpath, including on
// Windows runners whose TEMP contains an 8.3 short name.
const TEST_ROOT = realpathSync.native(mkdtempSync(join(tmpdir(), 'titora-workspace-')))
vi.mock('os', async importOriginal => ({
  ...await importOriginal<typeof import('os')>(),
  homedir: () => TEST_ROOT,
}))
async function listDir(path: string) {
  return (await directoryPage(randomUUID(), path)).entries
}

describe('fs:listDir logic', () => {
  beforeAll(() => {
    mkdirSync(join(TEST_ROOT, 'src', 'components'), { recursive: true })
    mkdirSync(join(TEST_ROOT, 'node_modules', 'lodash'), { recursive: true })
    mkdirSync(join(TEST_ROOT, '.git', 'objects'), { recursive: true })
    writeFileSync(join(TEST_ROOT, 'package.json'), '{}')
    writeFileSync(join(TEST_ROOT, 'README.md'), '# hi')
    writeFileSync(join(TEST_ROOT, '.env'), 'SECRET=1')
    writeFileSync(join(TEST_ROOT, 'src', 'index.ts'), 'export {}')
    writeFileSync(join(TEST_ROOT, 'src', 'App.tsx'), 'export {}')
    writeFileSync(join(TEST_ROOT, 'src', 'components', 'Button.tsx'), 'export {}')
    writeFileSync(join(TEST_ROOT, 'node_modules', 'lodash', 'index.js'), '')
  })

  afterAll(() => {
    rmSync(TEST_ROOT, { recursive: true, force: true })
  })

  it('lists files and directories, dirs first, sorted alphabetically', async () => {
    const result = await listDir(TEST_ROOT)
    const names = result.map(e => e.name)
    // .env and .git are dotfiles — should be filtered
    expect(names).not.toContain('.env')
    expect(names).not.toContain('.git')
    // dirs come first
    const firstFile = result.findIndex(e => !e.isDirectory)
    const lastDir = result.findLastIndex(e => e.isDirectory)
    if (firstFile >= 0 && lastDir >= 0) {
      expect(lastDir).toBeLessThan(firstFile)
    }
    // both dirs and files present
    expect(names).toContain('src')
    expect(names).toContain('node_modules')
    expect(names).toContain('package.json')
    expect(names).toContain('README.md')
  })

  it('lists subdirectory contents', async () => {
    const result = await listDir(join(TEST_ROOT, 'src'))
    const names = result.map(e => e.name)
    expect(names).toContain('components')
    expect(names).toContain('index.ts')
    expect(names).toContain('App.tsx')
    // components is a dir, should be first
    expect(result[0].name).toBe('components')
    expect(result[0].isDirectory).toBe(true)
  })

  it('returns correct path property', async () => {
    const result = await listDir(TEST_ROOT)
    const src = result.find(e => e.name === 'src')!
    expect(src.path).toBe(join(TEST_ROOT, 'src'))
  })

  it('blocks paths outside the home directory', async () => {
    await expect(listDir(join(homedir(), '..'))).rejects.toThrow()
  })

  it('rejects missing paths and invalid arguments', async () => {
    await expect(listDir(join(TEST_ROOT, 'missing'))).rejects.toThrow()
    await expect(listDir(null as any)).rejects.toThrow()
  })

  it('handles symlink escape attempt', async () => {
    const linkPath = join(TEST_ROOT, 'escape-link')
    try {
      symlinkSync(join(homedir(), '..'), linkPath, 'dir')
    } catch {
      // symlink creation may fail on some systems; skip
      return
    }
    // The link itself is under HOME, but it points to /etc
    // listDir should resolve symlink and block it
    await expect(listDir(linkPath)).rejects.toThrow()
    rmSync(linkPath)
  })

  it('case-insensitive sort', async () => {
    const subdir = join(TEST_ROOT, 'sort-test')
    mkdirSync(subdir, { recursive: true })
    writeFileSync(join(subdir, 'Alpha.ts'), '')
    writeFileSync(join(subdir, 'beta.ts'), '')
    writeFileSync(join(subdir, 'Charlie.ts'), '')
    const result = await listDir(subdir)
    const names = result.map(e => e.name)
    expect(names).toEqual(['Alpha.ts', 'beta.ts', 'Charlie.ts'])
    rmSync(subdir, { recursive: true, force: true })
  })

  it('dotfiles are hidden', async () => {
    const result = await listDir(TEST_ROOT)
    const dotfiles = result.filter(e => e.name.startsWith('.'))
    expect(dotfiles).toEqual([])
  })
  it('pages large directories without repeating entries and releases cancelled cursors', async () => {
    const dir = join(TEST_ROOT, 'large')
    mkdirSync(dir)
    for (let i = 0; i < 1280; i++) writeFileSync(join(dir, String(i)), '')
    const id = randomUUID()
    const first = await directoryPage(id, dir)
    expect(first.more).toBe(true)
    expect(first.entries).toHaveLength(500)
    const second = await directoryPage(id)
    const last = await directoryPage(id)
    expect(last.more).toBe(false)
    expect(new Set([...first.entries, ...second.entries, ...last.entries].map(e => e.name)).size).toBe(1280)
    await expect(directoryPage(id)).rejects.toThrow()
    await directoryPage(id, dir)
    closeDirectory(id)
    await expect(directoryPage(id)).rejects.toThrow()
  })

  it('limits text reads and checks image dimensions before decoding', async () => {
    const path = join(TEST_ROOT, 'large.txt')
    writeFileSync(path, 'x'.repeat(1024 * 1024 + 16))
    const preview = await readPreview(path)
    expect(preview.kind === 'text' && preview.next).toBe(16384)
    const nextPage = await readPreview(path, undefined, 16384)
    expect(nextPage.kind === 'text' && nextPage.next).toBe(32768)
    const png = Buffer.alloc(24)
    png.write('PNG', 1)
    png.writeUInt32BE(65536, 16)
    png.writeUInt32BE(65536, 20)
    const image = join(TEST_ROOT, 'huge.png')
    writeFileSync(image, png)
    expect(await readPreview(image)).toEqual({ kind: 'tooLarge' })
    expect(await readPreview(join(homedir(), '..'))).toEqual({ kind: 'unavailable' })
  })

})
