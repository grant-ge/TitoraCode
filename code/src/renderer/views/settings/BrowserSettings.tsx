import { useEffect, useRef, useState } from 'react'
import { useI18n } from '../../i18n'
import { BrowserInstances } from './BrowserInstances'

export function BrowserSettings() {
  const { t } = useI18n()
  return <div className="browser-preferences">
    <h4>Titora Browser</h4>
    <p>{t('browser.launchHint')}</p>
    <div className="browser-actions">
      <button className="settings-action" onClick={() => void window.api.browser?.openEmpty()}>
        {t('statusbar.openBrowser')}
      </button>
      {window.api.browserProfiles && <button className="settings-action" data-testid="browser-window"
        onClick={() => void window.api.browser?.newWindow()}>{t('browser.window')}</button>}
    </div>
    {window.api.defaultBrowser && <DefaultBrowser />}
    {window.api.browserProfiles && <BrowserInstances />}
  </div>
}

function DefaultBrowser() {
  const { t } = useI18n()
  const [status, setStatus] = useState<'loading' | 'current' | 'other' | 'error'>('loading')
  const defaults = window.api.defaultBrowser!
  const mac = window.api.platform === 'darwin'
  const pending = useRef(false)
  const revision = useRef(0)

  useEffect(() => {
    const check = async () => {
      if (pending.current) return
      const id = ++revision.current
      try {
        const current = await defaults.check()
        if (id === revision.current) setStatus(current ? 'current' : 'other')
      } catch {
        if (id === revision.current) setStatus('error')
      }
    }
    void check()
    window.addEventListener('focus', check)
    return () => { revision.current++; window.removeEventListener('focus', check) }
  }, [defaults])

  const update = async () => {
    if (pending.current) return
    pending.current = true
    revision.current++
    setStatus('loading')
    try {
      setStatus(await defaults.set() ? 'current' : window.api.platform === 'linux' ? 'error' : 'other')
    } catch { setStatus('error') }
    finally { pending.current = false }
  }

  return <>
    <h4>{t('browser.default')}</h4>
    <p>{t('browser.defaultHint')}</p>
    {status !== 'current' && <button className="settings-action primary" data-testid="browser-set-default"
      disabled={status === 'loading'} onClick={() => void update()}>{t('browser.setDefault')}</button>}
    <p role="status" data-testid="browser-default-state" data-state={status}>
      {status === 'current' ? t('browser.current') : status === 'error' ? t('browser.defaultError') : ''}
    </p>
    <p>{t(mac ? 'browser.macChangeHint' : 'browser.changeHint')}</p>
  </>
}
