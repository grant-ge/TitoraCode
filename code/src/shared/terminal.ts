export type Engine = 'claude' | 'codex'

export interface TerminalOptions {
  cwd: string
  engine?: Engine
  resume?: boolean
}

export interface TerminalSession {
  id: string
  cwd: string
  region: string
  timeZone: string
  environmentKey: string
  exited: boolean
  engine?: Engine
  cli?: { source: 'local' | 'managed'; path: string }
}

export interface CliInfo {
  engine: Engine
  installed: boolean
  path: string
  version: string | null
  source: 'managed' | 'auto' | 'custom' | 'invalid'
  configured: string | null
  candidates?: string[]
}

export interface CliDiagnostic {
  path: string
  version: string
  loggedIn: boolean | null
  networkVersion: number
  proxied: boolean
  timeZone: string
}
