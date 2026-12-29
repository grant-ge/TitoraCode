import { useI18n } from '../../i18n'
import { useState, useEffect, useCallback, useRef, type MouseEvent } from 'react'

interface FileEntry {
  name: string
  path: string
  isDirectory: boolean
}

interface TreeActions {
  onFileClick: (path: string) => void
  onNewHere: (path: string) => void
  onMenu: (event: MouseEvent, path: string) => void
}

export function FileTree({ rootPath, ...actions }: TreeActions & { rootPath: string }) {
  return (
    <div style={{ paddingLeft: 8 }}>
      <DirChildren parentPath={rootPath} depth={0} {...actions} />
    </div>
  )
}

function DirChildren({ parentPath, depth, ...actions }: TreeActions & {
  parentPath: string
  depth: number
}) {
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  const [loading, setLoading] = useState(true)

  const cursor = useRef('')
  const [pageNumber, setPageNumber] = useState(1)
  const [more, setMore] = useState(false)
  const [failed, setFailed] = useState(false)
  const { t } = useI18n()

  const load = useCallback(async (first: boolean) => {
    if (first) {
      if (cursor.current) window.api.fs.closeDirectory(cursor.current)
      cursor.current = crypto.randomUUID()
    }
    const id = cursor.current
    setLoading(true)
    setFailed(false)
    try {
      const result = await window.api.fs.directoryPage(id, first ? parentPath : undefined)
      if (cursor.current !== id) return
      setPageNumber(page => first ? 1 : page + 1)
      setEntries(result.entries)
      setMore(result.more)
    } catch {
      if (cursor.current === id) setFailed(true)
    } finally {
      if (cursor.current === id) setLoading(false)
    }
  }, [parentPath])

  useEffect(() => {
    void load(true)
    return () => {
      window.api.fs.closeDirectory(cursor.current)
      cursor.current = ''
    }
  }, [load])

  if (failed) return <button onClick={() => void load(true)}>{t('files.retry')}</button>

  if (loading) {
    return (
      <div style={{ padding: '2px 0 2px 8px', fontSize: 12, color: 'var(--text-muted)' }}>
        ...
      </div>
    )
  }

  if (!more && !entries?.length && pageNumber === 1) {
    return (
      <div style={{ padding: '2px 0 2px 8px', fontSize: 12, color: 'var(--text-muted)', fontStyle: 'italic' }}>
        {t('files.empty')}
      </div>
    )
  }

  return (
    <>
      {entries?.map((entry) => (
        entry.isDirectory ? (
          <DirNode key={entry.path} entry={entry} depth={depth} {...actions} />
        ) : (
          <FileNode key={entry.path} entry={entry} depth={depth} onFileClick={actions.onFileClick} />
        )
      ))}
      {pageNumber > 1 && <button onClick={() => void load(true)}>{t('files.first')}</button>}
      {more && <button onClick={() => void load(false)}>{t('files.next')}</button>}
    </>
  )
}

/** Directories that are typically huge and shouldn't be expanded by default. */
const HEAVY_DIRS = new Set([
  'node_modules', '.git', '.next', '.nuxt', 'dist', 'build', '.output',
  '__pycache__', '.venv', 'venv', '.tox', 'target', 'vendor',
  '.cache', '.parcel-cache', '.turbo', '.svelte-kit',
])

function DirNode({ entry, depth, ...actions }: TreeActions & { entry: FileEntry; depth: number }) {
  const [expanded, setExpanded] = useState(false)
  const { t } = useI18n()
  const toggle = () => setExpanded(value => !value)
  const launch = () => actions.onNewHere(entry.path)
  const label = t('sidebar.newHere') + ' · ' + entry.name
  if (depth > 8) return null

  return (
    <>
      <div className="directory-row" style={{ paddingLeft: depth * 12 + 4 }}
        onContextMenu={event => actions.onMenu(event, entry.path)}>
        <button className="project-expand" aria-expanded={expanded} aria-label={t('sidebar.files') + ' · ' + entry.name}
          onClick={toggle}>
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
        <button className="project-name" title={entry.path + '\n' + t('sidebar.directoryHint')}
          data-heavy={HEAVY_DIRS.has(entry.name)}
          onClick={event => { if (event.detail <= 1) toggle() }}
          onDoubleClick={() => { setExpanded(true); launch() }}
          onKeyDown={event => {
            if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
              event.preventDefault()
              if (!event.repeat) launch()
            }
          }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--accent)" strokeWidth="1.5">
            <path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z" />
          </svg>
          <span>{entry.name}</span>
        </button>
        <button className="project-action project-new" aria-label={label} title={label}
          onClick={event => { if (event.detail <= 1) launch() }}>+</button>
      </div>
      {expanded && <DirChildren parentPath={entry.path} depth={depth + 1} {...actions} />}
    </>
  )
}

function FileNode({ entry, depth, onFileClick }: {
  entry: FileEntry
  depth: number
  onFileClick: (path: string) => void
}) {
  const [hovered, setHovered] = useState(false)

  return (
    <button
      onClick={() => onFileClick(entry.path)}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{
        display: 'flex', width: '100%', alignItems: 'center', gap: 4,
        padding: '2px 4px 2px ' + (depth * 12 + 18) + 'px',
        borderRadius: 4, cursor: 'pointer', fontSize: 12,
        color: hovered ? 'var(--text-primary)' : 'var(--text-secondary)',
        background: hovered ? 'var(--bg-hover)' : 'transparent',
        transition: 'background 0.1s',
        userSelect: 'none',
      }}
      title={entry.path}
    >
      <FileIcon ext={getExt(entry.name)} />
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
        {entry.name}
      </span>
    </button>
  )
}

function getExt(name: string): string {
  const i = name.lastIndexOf('.')
  return i > 0 ? name.slice(i + 1).toLowerCase() : ''
}

// Static sets — allocated once, not per render
const CODE_EXTS = new Set(['ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs', 'java', 'c', 'cpp', 'h', 'cs', 'rb', 'swift', 'kt', 'vue', 'svelte', 'php'])
const CONFIG_EXTS = new Set(['json', 'yaml', 'yml', 'toml', 'xml', 'env', 'ini', 'cfg'])
const DOC_EXTS = new Set(['md', 'txt', 'rst', 'doc', 'pdf'])
const STYLE_EXTS = new Set(['css', 'scss', 'less', 'sass'])
const SHELL_EXTS = new Set(['sh', 'bash', 'zsh'])

function FileIcon({ ext }: { ext: string }) {
  let color = 'var(--text-muted)'
  if (CODE_EXTS.has(ext) || ext === 'html') color = '#e06c75'
  else if (CONFIG_EXTS.has(ext)) color = '#e5c07b'
  else if (DOC_EXTS.has(ext)) color = '#61afef'
  else if (STYLE_EXTS.has(ext)) color = '#c678dd'
  else if (SHELL_EXTS.has(ext)) color = '#98c379'

  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.5" style={{ flexShrink: 0 }}>
      <path d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z" />
      <polyline points="14 2 14 8 20 8" />
    </svg>
  )
}
