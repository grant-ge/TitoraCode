import { useEffect } from 'react'
import { useI18n } from '../../i18n'
import { useDesktop } from '../../stores/desktop'

export function DesktopSettings() {
  const { t, language } = useI18n()
  const { visible, menuFailed, menuPending, menu, login, pending, loginFailed, loginItem } = useDesktop()
  useEffect(() => {
    const refresh = () => void loginItem('status')
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [loginItem])

  const allowed = login === 'on' || login === 'off' || login === 'approval'
  return <section className="desktop-settings" data-testid="desktop-settings">
    <div className="desktop-option">
      <div>
        <strong>{t('desktop.menu')}</strong>
        <p>{t('desktop.menuHint')}</p>
      </div>
      <button className="desktop-switch" role="switch" aria-label={t('desktop.menu')}
        aria-checked={visible} disabled={menuPending} data-testid="menu-toggle"
        onClick={() => void menu(language === 'zh', !visible)} />
    </div>
    {menuFailed && <p role="alert">{t('desktop.menuError')}</p>}
    <div className="desktop-option">
      <div>
        <strong>{t('desktop.login')}</strong>
        <p role="status" data-testid="startup-state">{loginFailed ? t('desktop.failed')
          : login ? t(`desktop.${login}`) : t('desktop.checking')}</p>
      </div>
      {allowed && !loginFailed && <button className="desktop-switch" role="switch"
        aria-label={t('desktop.login')} aria-checked={login === 'approval' ? 'mixed' : login === 'on'}
        disabled={pending} onClick={() => void loginItem(login === 'off' ? 'enable' : 'disable')} />}
    </div>
    {loginFailed ? <button className="settings-action" disabled={pending}
      onClick={() => void loginItem('status')}>{t('versions.retry')}</button>
      : login === 'approval' && <button className="settings-action" disabled={pending}
        onClick={() => void loginItem('settings')}>{t('desktop.approve')}</button>}
    <p className="desktop-note">{t(window.api.deviceTunnel ? 'desktop.power' : 'desktop.sleep')}</p>
  </section>
}
