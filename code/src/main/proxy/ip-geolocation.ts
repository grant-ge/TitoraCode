import { isIP } from 'node:net'
import { validTimeZone, type ExitLocation } from '../../shared/detection'

export interface Observation {
  address: string
  location: ExitLocation
}

export function parseLocation(data: unknown, latency: number): Observation {
  const { ip, country_code, timezone, city } = data as Record<string, unknown>
  if (typeof ip !== 'string' || typeof country_code !== 'string' || !/^[A-Z]{2}$/.test(country_code)) {
    throw new Error('Invalid location')
  }
  const family = isIP(ip)
  if (family !== 4 && family !== 6) throw new Error('Invalid address')
  const address = family === 4 ? ip : new URL('http://[' + ip + ']').hostname.slice(1, -1)
  const maskedIp = family === 4 ? ip.split('.')[0] + '.***.***.' + ip.split('.')[3]
    : address.split(':').slice(0, 2).join(':') + ':…'
  return { address, location: {
    maskedIp, family, country: country_code, latency,
    timeZone: validTimeZone(timezone) ? timezone : '',
    city: typeof city === 'string' && /^[\p{L}\p{M} .'’-]{1,64}$/u.test(city) ? city : '',
  } }
}

export function parseTrace(text: string, latency: number) {
  return parseLocation({
    ip: /^ip=(\S+)/m.exec(text)?.[1],
    country_code: /^loc=([A-Z]{2})$/m.exec(text)?.[1],
  }, latency)
}

export function supportedLocale(country: string, installed: string[]) {
  const language = new Intl.Locale('und-' + country).maximize().language
  const candidate = language + '_' + country + '.UTF-8'
  const normalize = (name: string) => name.replace(/-/g, '').toLowerCase()
  return installed.find(value => normalize(value) === normalize(candidate))
}
