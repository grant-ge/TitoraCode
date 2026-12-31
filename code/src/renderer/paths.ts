export const basename = (path: string) => path.split(/[/\\]/).pop() || path

export const isAbsolutePath = (path: string) =>
  path.startsWith('/') || /^(?:[a-z]:[/\\]|\\\\)/i.test(path)

export function resolvePath(path: string, cwd: string, windows: boolean) {
  if (isAbsolutePath(path)) return path
  return cwd + (cwd.endsWith('/') || (windows && cwd.endsWith('\\')) ? '' : windows ? '\\' : '/') + path
}

export function editorPath(path: string) {
  const segments = path.split(/[/\\]/)
  return segments.map((s, i) => i === 0 && /^[a-z]:$/i.test(s) ? s : encodeURIComponent(s)).join('/')
}

export function quoteTerminalPath(path: string, windows: boolean) {
  return "'" + path.replaceAll("'", windows ? "''" : "'\\''") + "'"
}
