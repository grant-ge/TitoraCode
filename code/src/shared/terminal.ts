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
}

export interface CliInfo {
  engine: Engine
  installed: boolean
  path: string
  version: string | null
  source: 'managed' | 'auto' | 'custom' | 'invalid'
  configured: string | null
}

export interface CliDiagnostic {
  path: string
  version: string
  loggedIn: boolean | null
  networkVersion: number
  proxied: boolean
  timeZone: string
}
