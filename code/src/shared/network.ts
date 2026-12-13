import type { DetectionState } from './detection'

export interface NetworkProfile {
  proxyUrl: string
  tunnelUrl: string
  exitIp: string
  region: string
  useHelper: boolean
}

export type NetworkStage = 'preparing' | 'switching' | 'verifying' | 'cancelling'

export interface NetworkEnvironment {
  health?: 'unstable' | 'recovering' | 'failed'
  detection?: DetectionState
  stage?: NetworkStage
  expectedIp: string
  enabled: boolean
  version: number
  phase: 'off' | 'connecting' | 'on' | 'stopping' | 'error'
  region: string
  error: string
}

export const systemEnvironment: NetworkEnvironment = {
  expectedIp: '', enabled: false, version: 0, phase: 'off', region: 'auto', error: '',
}

export const REGION_ENV: Record<string, Record<string, string>> = {
  us:   { TZ: 'America/New_York',    LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', LC_CTYPE: 'en_US.UTF-8' },
  usw:  { TZ: 'America/Los_Angeles', LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', LC_CTYPE: 'en_US.UTF-8' },
  gb:   { TZ: 'Europe/London',       LANG: 'en_GB.UTF-8', LC_ALL: 'en_GB.UTF-8', LC_CTYPE: 'en_GB.UTF-8' },
  de:   { TZ: 'Europe/Berlin',       LANG: 'de_DE.UTF-8', LC_ALL: 'de_DE.UTF-8', LC_CTYPE: 'de_DE.UTF-8' },
  jp:   { TZ: 'Asia/Tokyo',          LANG: 'ja_JP.UTF-8', LC_ALL: 'ja_JP.UTF-8', LC_CTYPE: 'ja_JP.UTF-8' },
  kr:   { TZ: 'Asia/Seoul',          LANG: 'ko_KR.UTF-8', LC_ALL: 'ko_KR.UTF-8', LC_CTYPE: 'ko_KR.UTF-8' },
  sg:   { TZ: 'Asia/Singapore',      LANG: 'en_SG.UTF-8', LC_ALL: 'en_SG.UTF-8', LC_CTYPE: 'en_SG.UTF-8' },
  hk:   { TZ: 'Asia/Hong_Kong',      LANG: 'en_HK.UTF-8', LC_ALL: 'en_HK.UTF-8', LC_CTYPE: 'en_HK.UTF-8' },
  tw:   { TZ: 'Asia/Taipei',         LANG: 'zh_TW.UTF-8', LC_ALL: 'zh_TW.UTF-8', LC_CTYPE: 'zh_TW.UTF-8' },
  au:   { TZ: 'Australia/Sydney',    LANG: 'en_AU.UTF-8', LC_ALL: 'en_AU.UTF-8', LC_CTYPE: 'en_AU.UTF-8' },
  auto: {}, // no override — use real system locale
}
