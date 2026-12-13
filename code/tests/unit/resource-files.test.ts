import { it, expect } from 'vitest'
import { mkdtemp, open, rm, readFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { readTail, PasteStore } from '../../src/main/utils/resource-files'

it('bounds reads on sparse logs and never overwrites another paste', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'titora-files-'))
  try {
    const path = join(dir, 'test.log')
    for (const mb of [1, 16, 64, 256]) {
      const file = await open(path, 'w')
      try { await file.write('\nlast line', mb * 1024 * 1024) } finally { await file.close() }
      expect(await readTail(path)).toEqual({ content: 'last line', bytes: 262144, truncated: true })
    }
    const store = new PasteStore(dir, 3)
    const files = await Promise.all([1, 2, 3].map(i => store.save(Uint8Array.of(i).buffer)))
    expect(new Set(files).size).toBe(3)
    expect(await Promise.all(files.map(async f => (await readFile(f))[0]))).toEqual([1, 2, 3])
    await expect(store.save(new ArrayBuffer(1))).rejects.toThrow('limit')
  } finally { await rm(dir, { recursive: true, force: true }) }
})
