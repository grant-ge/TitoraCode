export type Engine = 'claude' | 'codex'

export interface TerminalOptions {
  cwd: string
  engine?: Engine
}

export interface TerminalSession {
  id: string
  cwd: string
  environmentVersion: number
  region: string
  timeZone: string
  environmentKey: string
  exited: boolean
  engine?: Engine
}
