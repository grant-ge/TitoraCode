import { invoke } from '@tauri-apps/api/core'

interface Recording {
  id: string
  cwd: string
  title: string
  createdAt: number
  closedAt?: number
  size: number
}

export const session = {
  list: () => invoke<Recording[]>('session_list'),
  page: async (id: string, offset: number, end?: number) => {
    const data = await invoke<ArrayBuffer>('session_page', { id, offset, end })
    if (data.byteLength <= 4) return null
    return { end: new DataView(data).getUint32(0, true), bytes: new Uint8Array(data, 4) }
  },
  search: (query: string) => invoke<{ id: string; matches: string[] }[]>('session_search', { query }),
  delete: (id: string) => invoke<void>('session_delete', { id, all: false }),
  clearAll: () => invoke<void>('session_delete', { all: true }),
}
