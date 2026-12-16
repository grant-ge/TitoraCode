import { create } from 'zustand'

// Keep drafts out of persisted settings and out of transcript reconciliation.
// An in-flight send owns a specific draft, never the next edit in that chat.
export const maxDraftLength = 128 * 1024
const maxDrafts = 32
export const useChatDrafts = create<ReadonlyMap<string, { text: string }>>(() => new Map())

export function editDraft(id: string, text: string) {
  const drafts = useChatDrafts.getState()
  if (text.length > maxDraftLength || (text && !drafts.has(id) && drafts.size >= maxDrafts)) return false
  const next = new Map(drafts)
  if (text) next.set(id, { text })
  else next.delete(id)
  useChatDrafts.setState(next, true)
  return true
}

export async function submitDraft(id: string, send: (id: string, text: string) => Promise<void>) {
  const draft = useChatDrafts.getState().get(id)
  if (!draft?.text.trim()) return
  await send(id, draft.text.trim())
  if (useChatDrafts.getState().get(id) === draft) editDraft(id, '')
}
