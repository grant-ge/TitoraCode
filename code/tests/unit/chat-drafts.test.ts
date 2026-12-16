import { afterEach, expect, it, vi } from 'vitest'
import { editDraft, maxDraftLength, submitDraft, useChatDrafts } from '../../src/renderer/stores/chatDrafts'

const get = (id: string) => useChatDrafts.getState().get(id)?.text
afterEach(() => { useChatDrafts.setState(new Map(), true) })

it('retains unsent text after failure and only clears the submitted conversation', async () => {
  editDraft('a', '  hello ')
  editDraft('b', 'other')
  const send = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(undefined)
  await expect(submitDraft('a', send)).rejects.toThrow('offline')
  expect(get('a')).toBe('  hello ')
  await submitDraft('a', send)
  expect(send).toHaveBeenCalledWith('a', 'hello')
  expect(get('a')).toBeUndefined()
  expect(get('b')).toBe('other')
})

it('leaves a newer draft intact even if the user retyped the same message', async () => {
  editDraft('a', 'one')
  await submitDraft('a', async () => {
    editDraft('a', '')
    editDraft('a', 'one')
  })
  expect(get('a')).toBe('one')
})

it('rejects oversize edits and new drafts at capacity without silently evicting prior work', () => {
  for (let i = 0; i < 32; i++) expect(editDraft(String(i), 'draft')).toBe(true)
  expect(editDraft('next', 'overflow')).toBe(false)
  expect(editDraft('0', 'x'.repeat(maxDraftLength + 1))).toBe(false)
  expect(get('0')).toBe('draft')
  expect(editDraft('0', 'changed')).toBe(true)
  editDraft('0', '')
  expect(editDraft('next', 'fits')).toBe(true)
})
