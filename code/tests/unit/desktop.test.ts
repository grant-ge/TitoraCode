import { afterEach, describe, expect, it, vi } from 'vitest'
import { useDesktop } from '../../src/renderer/stores/desktop'

function setup() {
  const system = { loginItem: vi.fn(), menu: vi.fn() }
  const setItem = vi.fn()
  vi.stubGlobal('window', { api: { system } })
  vi.stubGlobal('localStorage', { setItem })
  return { ...system, setItem }
}

const state = useDesktop.getState

afterEach(() => {
  useDesktop.setState(useDesktop.getInitialState(), true)
  vi.unstubAllGlobals()
})

describe('macOS desktop settings', () => {
  it('blocks concurrent changes and reads approval from the OS on focus', async () => {
    const { loginItem, setItem } = setup()
    loginItem.mockResolvedValueOnce('approval').mockResolvedValueOnce('on')
    const enabling = state().loginItem('enable')
    expect(state().pending).toBe(true)
    await state().loginItem('disable')
    await enabling
    expect(state().login).toBe('approval')
    await state().loginItem('status')
    expect(loginItem.mock.calls).toEqual([['enable'], ['status']])
    expect(state().login).toBe('on')
    expect(setItem).not.toHaveBeenCalled()
  })

  it('recovers from a rejected login item operation without assuming success', async () => {
    setup().loginItem.mockRejectedValueOnce(new Error()).mockResolvedValueOnce('off')
    await state().loginItem('enable')
    expect(state()).toMatchObject({ pending: false, loginFailed: true })
    expect(state().login).toBeUndefined()
    await state().loginItem('status')
    expect(state()).toMatchObject({ pending: false, loginFailed: false, login: 'off' })
  })

  it('only saves confirmed toggles and preserves them during a language refresh', async () => {
    const { menu, setItem } = setup()
    menu.mockRejectedValueOnce(new Error())
    await state().menu(true, false)
    expect(state()).toMatchObject({ visible: true, menuFailed: true, menuPending: false })
    expect(setItem).not.toHaveBeenCalled()
    await Promise.all([state().menu(true, false), state().menu(false)])
    expect(menu.mock.calls).toEqual([[false, true], [false, true], [false, false]])
    expect(setItem.mock.calls).toEqual([['titora-menu-bar', 'off']])
    expect(state()).toMatchObject({ visible: false, menuFailed: false, menuPending: false })
  })
})
