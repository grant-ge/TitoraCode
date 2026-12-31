import { expect, it } from 'vitest'
import { basename, editorPath, isAbsolutePath, quoteTerminalPath, resolvePath } from '../../src/renderer/paths'

it('keeps drive and shared paths intact when opening previews from Windows', () => {
  const file = "D:\\项目\\O'Brien #1\\index.ts"
  expect(basename(file)).toBe('index.ts')
  expect(basename('D:\\项目')).toBe('项目')
  expect(editorPath(file)).toBe("D:/%E9%A1%B9%E7%9B%AE/O'Brien%20%231/index.ts")
  expect(resolvePath(file, 'C:\\src', true)).toBe(file)
  expect(resolvePath('index.ts', 'D:\\', true)).toBe('D:\\index.ts')
  expect(resolvePath('docs\\a.txt', 'D:\\src', true)).toBe('D:\\src\\docs\\a.txt')
  expect(isAbsolutePath('\\\\server\\share\\a.txt')).toBe(true)
  expect(isAbsolutePath('d:/docs/readme.txt')).toBe(true)
  expect(isAbsolutePath('D:relative.txt')).toBe(false)
  expect(quoteTerminalPath(file, true)).toBe("'D:\\项目\\O''Brien #1\\index.ts'")
})

it('preserves Unix paths and quoting', () => {
  expect(resolvePath('note.md', '/', false)).toBe('/note.md')
  expect(resolvePath('/home/path', '/tmp', false)).toBe('/home/path')
  expect(resolvePath('note.md', '/usr/local', false)).toBe('/usr/local/note.md')
  expect(quoteTerminalPath("/tmp/O'Brien.png", false)).toBe("'/tmp/O'\\''Brien.png'")
})
