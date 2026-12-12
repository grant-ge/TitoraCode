export interface DetectionSettings {
  consent: 'ask' | 'enabled' | 'disabled'
  watch: boolean
  matchTimeZone: boolean
  matchLanguage: boolean
  timeZone: string
}

export const defaultDetection: DetectionSettings = {
  consent: 'ask', watch: true, matchTimeZone: true, matchLanguage: false, timeZone: '',
}

export interface ExitLocation {
  maskedIp: string
  family: 4 | 6
  country: string
  city: string
  timeZone: string
  latency: number
}

export interface ExitReport {
  shell: ExitLocation | null
  system: ExitLocation | null
  mismatch: boolean
  checkedAt: number
  locale?: string
  diagnostics?: {
    ipv4: ExitLocation | null
    ipv6: ExitLocation | null
    alternate: ExitLocation | null
    different: boolean
  }
}

export interface ShellEnvironment {
  key: string
  region: string
  timeZone: string
  language: string
}

export interface DetectionState {
  settings: DetectionSettings
  checking: boolean
  report: ExitReport | null
  effective: ShellEnvironment
}

export function validTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 80 || !/^(UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)+)$/.test(value)) return false
  try {
    new Intl.DateTimeFormat('en', { timeZone: value })
    return true
  } catch { return false }
}
