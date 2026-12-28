import regions from '../../../shared/regions.json'
import { useI18n } from '../../i18n'

export function RegionSelect({ value, change, exit = true }: { value: string; exit?: boolean; change: (id: string) => void }) {
  const { t, language } = useI18n()
  const names = new Intl.DisplayNames([language], { type: 'region' })
  const location = (id: string, locale: string) => {
    if (id === 'us') return t('region.east')
    if (id === 'usw') return t('region.west')
    if (id === 'au') return t('region.sydney')
    return names.of(locale.split('-')[1]) ?? locale
  }
  return <select className="settings-select" aria-label={t('settings.proxyRegion')} value={value}
    onChange={event => change(event.target.value)}>
    <option value="auto">{t('region.system')}</option>
    {exit && <option value="exit">{t('region.exit')}</option>}
    {regions.map(({ id, locale }) =>
      <option key={id} value={id}>{location(id, locale)} · {locale}</option>)}
  </select>
}
