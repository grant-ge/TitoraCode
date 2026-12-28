import { expect, it } from 'vitest'
import { parseProfiles } from '../../src/renderer/views/settings/browserProfiles'

const profile = { name: 'Profile A', id: '6d37192c-4fea-4f21-97d6-e5258edc91a0', region: 'jp' }

it('keeps browser profile references separate from upstream credentials', () => {
  const saved = { ...profile, region: 'exit', network: 'saved', node: 'Tokyo' }
  expect(parseProfiles(JSON.stringify([{ ...saved, proxyUrl: 'secret', password: 'secret' }]))).toEqual([saved])
})

it('rejects invalid profiles instead of silently reopening them on the default route', () => {
  for (const value of [
    [profile, profile], [{ ...profile, id: '../../other' }], [{ ...profile, region: 'exit' }],
    [{ ...profile, region: 'invalid' }], [{ ...profile, node: 'orphan' }],
    [{ ...profile, name: ' ' }], [{ ...profile, network: '' }], null,
  ]) expect(() => parseProfiles(JSON.stringify(value))).toThrow()
})
