import { useEffect, useState } from 'react'
import type { NetworkRate } from '../../../shared/network'
import { useI18n } from '../../i18n'

export function formatRate(value?: number) {
  if (value == null || !Number.isSafeInteger(value) || value < 0) return '—'
  const units = ['B/s', 'KB/s', 'MB/s', 'GB/s', 'TB/s']
  let unit = 0
  let rate = value
  while (rate >= 1000 && unit < units.length - 1) {
    rate /= 1000
    unit++
  }
  return rate.toFixed(unit && rate < 10 ? 1 : 0) + ' ' + units[unit]
}

export function TrafficRate({ version }: { version: number }) {
  const { t } = useI18n()
  const [rate, setRate] = useState<NetworkRate | null>(null)
  useEffect(() => {
    let disposed = false
    let pending = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const sample = async () => {
      if (pending || disposed || document.hidden) return
      pending = true
      const start = performance.now()
      const next = await window.api.network.traffic(version).catch(() => null)
      pending = false
      if (disposed || document.hidden) return
      setRate(next)
      timer = setTimeout(sample, next ? Math.max(0, 800 - (performance.now() - start)) : 2500)
    }
    const visibility = () => {
      clearTimeout(timer)
      if (document.hidden) setRate(null)
      else void sample()
    }
    document.addEventListener('visibilitychange', visibility)
    void sample()
    return () => {
      disposed = true
      document.removeEventListener('visibilitychange', visibility)
      clearTimeout(timer)
    }
  }, [version])

  const up = formatRate(rate?.up)
  const down = formatRate(rate?.down)
  const label = [t('net.traffic'), t('net.upload') + ' ' + up, t('net.download') + ' ' + down].join(' · ')
  return <span id="network-rates" className="network-rates" data-testid="network-rates" role="img" aria-label={label} title={label}>
    <span data-testid="network-up"><b>↑</b>{up}</span>
    <span data-testid="network-down"><b>↓</b>{down}</span>
  </span>
}
