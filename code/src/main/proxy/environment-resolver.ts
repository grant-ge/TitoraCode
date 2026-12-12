import { defaultDetection, validTimeZone, type DetectionSettings, type ExitReport } from '../../shared/detection'
import { REGION_ENV, type NetworkEnvironment } from '../../shared/network'

export function validateDetection(input: DetectionSettings): DetectionSettings {
  if (!input || !['ask', 'enabled', 'disabled'].includes(input.consent) ||
    typeof input.watch !== 'boolean' || typeof input.matchTimeZone !== 'boolean' ||
    typeof input.matchLanguage !== 'boolean' || (input.timeZone !== '' && !validTimeZone(input.timeZone))) {
    throw new Error('Invalid network detection settings')
  }
  const { consent, watch, matchTimeZone, matchLanguage, timeZone } = input
  // Intl accepts case-insensitive names but Unix TZ file lookups can be case-sensitive.
  const zone = timeZone && new Intl.DateTimeFormat('en', { timeZone }).resolvedOptions().timeZone
  return { consent, watch, matchTimeZone, matchLanguage, timeZone: zone }
}

export function resolveEnvironment(network: NetworkEnvironment, system: Record<string, string>,
  report: ExitReport | null, settings = defaultDetection) {
  const values = { ...system }
  let region = 'auto'
  if (network.enabled) {
    region = network.region
    Object.assign(values, REGION_ENV[region])
  } else if (settings.consent === 'enabled') {
    const shell = report?.shell
    if (settings.timeZone) {
      values.TZ = settings.timeZone
      region = settings.timeZone.split('/').at(-1)!.replaceAll('_', ' ')
    } else if (settings.matchTimeZone && shell?.timeZone) {
      values.TZ = shell.timeZone
      region = shell.country.toLowerCase()
    }
    if (settings.matchLanguage && shell && report?.locale) {
      values.LANG = values.LC_CTYPE = values.LC_ALL = report.locale
      if (region === 'auto') region = shell.country.toLowerCase()
    }
  }
  const { TZ, LANG, LC_ALL, LC_CTYPE } = values
  const key = JSON.stringify([TZ, LANG, LC_ALL, LC_CTYPE])
  return { values, effective: { key, region, timeZone: TZ, language: LC_ALL || LANG } }
}
