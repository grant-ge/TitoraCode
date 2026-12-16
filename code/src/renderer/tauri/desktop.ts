import { invoke } from '@tauri-apps/api/core'

export type LoginState = 'off' | 'on' | 'approval' | 'unsupported' | 'unbundled'
export type LoginAction = 'status' | 'enable' | 'disable' | 'settings'

export const system = {
  menu: (visible: boolean, chinese: boolean) => invoke<void>('desktop_menu', { visible, chinese }),
  loginItem: (action: LoginAction) => invoke<LoginState>('desktop_login', { action }),
  acknowledge: () => invoke<void>('desktop_acknowledge'),
}
