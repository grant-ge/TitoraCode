import { useCallback, useEffect, useRef, useState } from 'react'
import type { ServiceAction, ServiceStatus } from '../../../shared/network'
import { useI18n } from '../../i18n'
import { useNetworkStore } from '../../stores/network'
import { DeviceTunnel } from './DeviceTunnel'

export function MacNetworkService() {
  const { t } = useI18n()
  const tunnel = useNetworkStore(s => s.environment.appProxy?.tunnel)
  const [status, setStatus] = useState<ServiceStatus>()
  const [pending, setPending] = useState(false)
  const [confirm, setConfirm] = useState<'unregister' | 'repair'>()
  const [error, setError] = useState('')
  const running = useRef(false)
  const active = tunnel && ['starting', 'on', 'stopping'].includes(tunnel.phase)
  const run = useCallback(async (action: ServiceAction) => {
    if (running.current) return
    running.current = true
    setPending(true)
    setError('')
    setConfirm(undefined)
    try {
      setStatus(await window.api.network.service(action))
      if (action !== 'check') window.dispatchEvent(new Event('network-service-change'))
    } catch (e) {
      setStatus('failed')
      if (e instanceof Error) setError(e.message)
    } finally {
      running.current = false
      setPending(false)
    }
  }, [])

  useEffect(() => {
    const check = () => void run('check')
    check()
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [run])

  const label = status === 'pending' ? 'approvalPending' : status
  const registered = status === 'ready' || status === 'pending' || status === 'repair'
  return <>
    <div className="policy-line">
      <strong role="status" data-service={status}>{pending || !label ? t('network.loading')
        : error || t(`policy.${label}`)}</strong>
      <button className="settings-action" disabled={pending} onClick={() => void run('check')}>{t('policy.refresh')}</button>
    </div>
    {status === 'pending' && <p>{t('policy.approval')}</p>}
    {status === 'unregistered' && <p>{t('policy.explain')}</p>}
    {(status === 'ready' || active || tunnel?.error) && <DeviceTunnel expanded verified={status === 'ready'} />}
    <p>{t('policy.macHint')}</p>
    <p>{t('policy.macPreview')}</p>
    {!active && !pending && !tunnel?.cleanupPending && <div className="policy-tools">
      {confirm ? <>
        <p>{t(confirm === 'repair' ? 'policy.repairConfirm' : 'policy.removeConfirm')}</p>
        <button className="settings-action" onClick={() => setConfirm(undefined)}>{t('network.cancel')}</button>
        <button className="settings-action" onClick={() => void run(confirm)}>
          {t(confirm === 'repair' ? 'policy.repairAction' : 'policy.unregister')}
        </button>
      </> : <>
        {status === 'unregistered' && <button className="settings-action primary" data-testid="service-register"
          onClick={() => void run('register')}>{t('policy.register')}</button>}
        {status === 'pending' && <button className="settings-action primary" data-testid="service-settings"
          onClick={() => void run('settings')}>{t('policy.settings')}</button>}
        {status === 'repair' && <button className="settings-action" onClick={() => setConfirm('repair')}>{t('policy.repairAction')}</button>}
        {registered && <button className="settings-action" data-testid="service-unregister" onClick={() => setConfirm('unregister')}>{t('policy.unregister')}</button>}
      </>}
    </div>}
  </>
}
