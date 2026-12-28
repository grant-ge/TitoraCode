import { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import { useNetworkStore } from '../../stores/network'

export function DeviceTunnel({ expanded = false, verified = false }: { expanded?: boolean; verified?: boolean }) {
  const { t } = useI18n()
  const environment = useNetworkStore(s => s.environment)
  const tunnel = environment.appProxy?.tunnel
  const [confirmation, setConfirmation] = useState<number>()
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const [system, setSystem] = useState(false)
  const change = expanded ? window.api.deviceRoute : window.api.deviceTunnel
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    if (!change || verified) return
    let current = 0
    const inspect = () => {
      const id = ++current
      void window.api.network.service('inspect').then(state => {
        if (current === id) setEnabled(state === 'enabled')
      }, () => { if (current === id) setEnabled(false) })
    }
    inspect()
    window.addEventListener('focus', inspect)
    window.addEventListener('network-service-change', inspect)
    return () => {
      current++
      window.removeEventListener('focus', inspect)
      window.removeEventListener('network-service-change', inspect)
    }
  }, [change, verified])
  if (!change || !tunnel) return <p className="network-region-hint">{t(window.api.platform === 'linux' ? 'linux.scope' : 'nodes.previewScope')}</p>
  const on = tunnel.phase === 'on'
  const starting = tunnel.phase === 'starting'
  const busy = starting || tunnel.phase === 'stopping' || pending
  if (tunnel.cleanupPending || (!verified && !enabled && !on && !busy)) {
    return failure || tunnel.error ? <p role="alert" className="node-error">{tunnel.error || failure}</p> : null
  }
  const confirm = confirmation === environment.version && !on && !busy
  const submit = async (enable: boolean) => {
    setPending(true)
    setFailure('')
    setConfirmation(undefined)
    try {
      const result = await change(enable, system)
      if (!result.success) setFailure(result.error || t('network.error'))
    } catch { setFailure(t('network.error')) }
    finally { setPending(false) }
  }
  return <div className="device-tunnel" data-phase={tunnel.phase}>
    {expanded && !busy && !on && !confirm && <select className="settings-select" aria-label={t('policy.mac')}
      value={system ? 'system' : 'tun'} onChange={e => setSystem(e.target.value === 'system')}>
      <option value="tun">{t('nodes.deviceStart')}</option>
      <option value="system">{t('policy.system')}</option>
    </select>}
    <p className="network-region-hint">{t(on ? tunnel.system ? 'policy.systemOn' : 'nodes.deviceOn'
      : confirm ? system ? 'policy.systemConsent' : 'nodes.deviceConsent'
      : busy ? 'nodes.deviceBusy' : environment.appProxy?.extras ? 'policy.extraHint' : 'nodes.appScope')}</p>
    {(failure || tunnel.error) && <p role="alert" className="node-error">{failure || tunnel.error}</p>}
    <div className="node-tools">
      {confirm && <button className="settings-action" onClick={() => setConfirmation(undefined)}>{t('network.cancel')}</button>}
      {starting ? <button className="settings-action" onClick={() => void window.api.network.cancel()}>{t('network.cancel')}</button>
        : (on || environment.phase === 'on') && <button data-testid="toggle-device-tunnel" className="settings-action"
          disabled={busy || !!environment.stage || (!on && !environment.appProxy?.actualIp)}
          onClick={() => on || confirm ? void submit(!on) : setConfirmation(environment.version)}>
          {t(on ? tunnel.system ? 'policy.systemStop' : 'nodes.deviceStop' : confirm ? 'nodes.deviceConfirm' : system ? 'policy.systemStart' : 'nodes.deviceStart')}
        </button>}
    </div>
  </div>
}
