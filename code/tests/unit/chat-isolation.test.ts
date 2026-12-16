import { describe, it, expect } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { resolve } from 'path'

const REPO = resolve(__dirname, '../..')

function read(relPath: string): string {
  return readFileSync(resolve(REPO, relPath), 'utf8')
}

describe('ChatErrorBoundary', () => {
  it('file exists', () => {
    expect(existsSync(resolve(REPO, 'src/renderer/views/chat/ChatErrorBoundary.tsx'))).toBe(true)
  })

  it('exports ChatErrorBoundary class', () => {
    const src = read('src/renderer/views/chat/ChatErrorBoundary.tsx')
    expect(src).toMatch(/export class ChatErrorBoundary/)
  })

  it('has onFallbackToCliMode prop', () => {
    const src = read('src/renderer/views/chat/ChatErrorBoundary.tsx')
    expect(src).toMatch(/onFallbackToCliMode/)
  })

  it('has handleRetry method', () => {
    const src = read('src/renderer/views/chat/ChatErrorBoundary.tsx')
    expect(src).toMatch(/handleRetry/)
  })
})

describe('TerminalApp.tsx chat drawer isolation', () => {
  // Chat was moved from App.tsx (full mode switch) to TerminalApp.tsx (right drawer).
  // ChatErrorBoundary now wraps ChatDrawer inside TerminalApp.
  const terminalAppTsx = read('src/renderer/TerminalApp.tsx')

  it('imports ChatErrorBoundary', () => {
    expect(terminalAppTsx).toMatch(/import.*ChatErrorBoundary.*from/)
  })

  it('wraps ChatDrawer in ChatErrorBoundary', () => {
    expect(terminalAppTsx).toMatch(/<ChatErrorBoundary/)
    expect(terminalAppTsx).toMatch(/<ChatDrawer/)
  })

  it('provides onFallbackToCliMode callback', () => {
    expect(terminalAppTsx).toMatch(/onFallbackToCliMode/)
  })

  it('App.tsx does NOT directly reference useChatStore', () => {
    const appTsx = read('src/renderer/App.tsx')
    expect(appTsx).not.toMatch(/useChatStore/)
  })
})

describe('loadChatList deduplication', () => {
  const chatStoreTsx = read('src/renderer/stores/chat.ts')

  it('compares prev and new list before calling set()', () => {
    expect(chatStoreTsx).toMatch(/prev\.length === chats\.length/)
    expect(chatStoreTsx).toMatch(/prev\.every/)
    expect(chatStoreTsx).toMatch(/c\.id === chats\[i\]\.id/)
    expect(chatStoreTsx).toMatch(/c\.updatedAt === chats\[i\]\.updatedAt/)
  })
})

describe('ChatDrawer createNew error handling', () => {
  const drawerTsx = read('src/renderer/views/chat/ChatDrawer.tsx')

  it('wraps createNew in try/catch', () => {
    expect(drawerTsx).toMatch(/const createNewChat = useCallback\(async \(engine: 'claude' \| 'codex' = 'claude'\) => \{/)
    expect(drawerTsx).toMatch(/try \{/)
    expect(drawerTsx).toMatch(/\} catch \(err\)/)
  })

  it('eagerly refreshes chat list before selecting', () => {
    expect(drawerTsx).toMatch(/await loadChatList\(\)/)
  })
})
