import { useState } from 'react'
import { useI18n } from '../../i18n'
import { useNetworkStore } from '../../stores/network'

export function DeviceTunnel() {
  const { t } = useI18n()
  const environment = useNetworkStore(s => s.environment)
  const tunnel = environment.appProxy?.tunnel
  const [confirmation, setConfirmation] = useState<number>()
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const change = window.api.deviceTunnel
  if (!change || !tunnel) return <p className="network-region-hint">{t('nodes.previewScope')}</p>
  const on = tunnel.phase === 'on'
  const starting = tunnel.phase === 'starting'
  const busy = starting || tunnel.phase === 'stopping' || pending
  const confirm = confirmation === environment.version && !on && !busy
  const submit = async (enable: boolean) => {
    setPending(true)
    setFailure('')
    setConfirmation(undefined)
    try {
      const result = await change(enable)
      if (!result.success) setFailure(result.error || t('network.error'))
    } catch { setFailure(t('network.error')) }
    finally { setPending(false) }
  }
  return <div className="device-tunnel" data-phase={tunnel.phase}>
    <p className="network-region-hint">{t(on ? 'nodes.deviceOn' : confirm ? 'nodes.deviceConsent'
      : starting || busy ? 'nodes.deviceBusy' : 'nodes.appScope')}</p>
    {(failure || tunnel.error) && <p role="alert" className="node-error">{failure || tunnel.error}</p>}
    <div className="node-tools">
      {confirm && <button className="settings-action" onClick={() => setConfirmation(undefined)}>{t('network.cancel')}</button>}
      {starting ? <button className="settings-action" onClick={() => void window.api.network.cancel()}>{t('network.cancel')}</button>
        : (on || environment.phase === 'on') && <button data-testid="toggle-device-tunnel" className="settings-action"
          disabled={busy || !!environment.stage || (!on && !environment.appProxy?.actualIp)}
          onClick={() => on || confirm ? void submit(!on) : setConfirmation(environment.version)}>
          {t(on ? 'nodes.deviceStop' : confirm ? 'nodes.deviceConfirm' : 'nodes.deviceStart')}
        </button>}
    </div>
  </div>
}
