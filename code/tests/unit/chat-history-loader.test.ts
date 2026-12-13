import { codexEngine } from '../../src/main/chat/engines/codex'
import { describe, it, expect, beforeEach } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { loadHistory, loadHistoryPage, encodeCwd } from '../../src/main/chat/history-loader'
import type { ChatMeta } from '../../src/main/chat/chat-types'

function makeMeta(overrides: Partial<ChatMeta> = {}): ChatMeta {
  return {
    id: 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',
    title: 't',
    createdAt: 0,
    updatedAt: 0,
    cwd: '/Users/foo/bar',
    mountedDirs: [],
    claudeSessionId: 'sess-1',
    cliVersion: '2.1.98',
    messageCount: 0,
    starred: false,
    ...overrides,
  }
}

function writeJsonl(path: string, lines: unknown[]) {
  writeFileSync(path, lines.map((l) => JSON.stringify(l)).join('\n') + '\n')
}

describe('encodeCwd', () => {
  it('replaces every "/" with "-"', () => {
    expect(encodeCwd('/Users/alice/proj')).toBe('-Users-alice-proj')
  })
  it('handles unicode', () => {
    expect(encodeCwd('/工作/项目')).toBe('-工作-项目')
  })
  it('normalizes backslashes to forward slashes first (Windows)', () => {
    expect(encodeCwd('C:\\Users\\alice\\proj')).toBe('C:-Users-alice-proj')
  })
  it('handles mixed separators', () => {
    expect(encodeCwd('C:\\Users/alice\\proj')).toBe('C:-Users-alice-proj')
  })
})

describe('loadHistory', () => {
  let configDir: string

  beforeEach(() => {
    configDir = mkdtempSync(join(tmpdir(), 'claude-cfg-'))
  })

  it('returns [] when session id is null', async () => {
    const events = await loadHistory(makeMeta({ claudeSessionId: null }), configDir)
    expect(events).toEqual([])
  })

  it('returns [] when the jsonl file is missing', async () => {
    const events = await loadHistory(makeMeta(), configDir)
    expect(events).toEqual([])
  })

  it('normalizes each JSONL line through the normalizer', async () => {
    const meta = makeMeta()
    const projDir = join(configDir, 'projects', encodeCwd(meta.cwd))
    mkdirSync(projDir, { recursive: true })
    writeJsonl(join(projDir, `${meta.claudeSessionId}.jsonl`), [
      { type: 'system', subtype: 'init', session_id: meta.claudeSessionId },
      { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    ])
    const events = await loadHistory(meta, configDir)
    expect(events.some((e) => e.kind === 'meta' && (e as any).sessionId === meta.claudeSessionId)).toBe(true)
    expect(events.some((e) => e.kind === 'text' && (e as any).delta === 'hi')).toBe(true)
    expect(events.some((e) => e.kind === 'tool_result')).toBe(true)
  })

  it('fetches complete pages backwards from a large history without splitting Unicode records', async () => {
    const meta = makeMeta()
    const dir = join(configDir, 'projects', encodeCwd(meta.cwd))
    mkdirSync(dir, { recursive: true })
    const texts = Array.from({ length: 96 }, (_, index) => index + '中'.repeat(1600))
    writeJsonl(join(dir, meta.claudeSessionId + '.jsonl'), texts.map(content => ({ type: 'user', message: { content } })))
    let cursor: number | undefined
    let actual: string[] = []
    do {
      const page = await loadHistoryPage(meta, configDir, cursor)
      actual = [...page.events.flatMap(event => event.kind === 'user_text' ? [event.text] : []), ...actual]
      cursor = page.before ?? undefined
    } while (cursor)
    expect(actual).toEqual(texts)
  })

  it('skips malformed lines without throwing', async () => {
    const meta = makeMeta()
    const projDir = join(configDir, 'projects', encodeCwd(meta.cwd))
    mkdirSync(projDir, { recursive: true })
    writeFileSync(
      join(projDir, `${meta.claudeSessionId}.jsonl`),
      'not-json\n{"type":"assistant","message":{"content":[{"type":"text","text":"survived"}]}}\n{oops\n',
    )
    const events = await loadHistory(meta, configDir)
    expect(events.some((e) => e.kind === 'text' && (e as any).delta === 'survived')).toBe(true)
  })
})

it('resumes legacy Codex metadata with restricted permissions and reads only Codex events', async () => {
  const home = mkdtempSync(join(tmpdir(), 'titora-codex-'))
  const meta = makeMeta({ engine: 'codex', claudeSessionId: 'thread-1', createdAt: Date.now() })
  const args = codexEngine.buildArgs({ meta, text: '--help' })
  expect(args.slice(-4)).toEqual(['resume', 'thread-1', '--', '--help'])
  expect(args).toContain('workspace-write')
  expect(args.join(' ')).not.toContain('dangerously')
  expect(codexEngine.normalize({ type: 'thread.started', thread_id: 'thread-1' })[0]).toMatchObject({ sessionId: 'thread-1' })
  expect(codexEngine.normalize({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }))
    .toEqual([{ kind: 'text', delta: 'ok' }])
  const day = join(home, 'sessions', ...new Date().toISOString().slice(0, 10).split('-'))
  mkdirSync(day, { recursive: true })
  writeJsonl(join(day, 'rollout-test-thread-1.jsonl'), [
    { type: 'event_msg', payload: { type: 'user_message', message: 'hello' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'ok' } },
  ])
  const page = await codexEngine.history(meta, home)
  expect(page.events).toEqual([{ kind: 'user_text', text: 'hello' }, { kind: 'text', delta: 'ok' }])
})
