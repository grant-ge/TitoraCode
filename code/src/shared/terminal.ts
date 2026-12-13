export interface TerminalOptions {
  cwd: string
  env?: Record<string, string>
  launchClaude?: boolean
}

export interface TerminalSession {
  id: string
  cwd: string
  environmentVersion: number
  region: string
  timeZone: string
  environmentKey: string
  exited: boolean
}

export type TerminalResult = Omit<TerminalSession, 'cwd' | 'exited'> & { error?: never } |
  { error: string; id?: never }

export interface ResourceSnapshot {
  processes: number
  channels: number
  chats: number
  stats: number
  recordings: number
  browsers: number
  pages: number
  descriptors?: number
  heapBytes: number
  rssBytes: number
}
