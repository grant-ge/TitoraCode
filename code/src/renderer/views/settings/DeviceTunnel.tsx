import { useEffect, useState } from 'react'
import { useI18n } from '../../i18n'
import { useNetworkStore } from '../../stores/network'

export function DeviceTunnel({ expanded = false, verified = false }: { expanded?: boolean; verified?: boolean }) {
  const { t } = useI18n()
  const environment = useNetworkStore(s => s.environment)
  const tunnel = environment.appProxy?.tunnel
  const [confirmation, setConfirmation] = useState<{ version: number; port?: number }>()
  const [pending, setPending] = useState(false)
  const [failure, setFailure] = useState('')
  const linux = window.api.platform === 'linux'
  const [system, setSystem] = useState(linux)
  const change = expanded ? window.api.deviceRoute : window.api.deviceTunnel
  const [enabled, setEnabled] = useState(false)
  useEffect(() => {
    if (linux || !change || verified) return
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
  }, [change, verified, linux])
  if (!change || !tunnel) return <p className="network-region-hint">{t('nodes.previewScope')}</p>
  const on = tunnel.phase === 'on'
  const starting = tunnel.phase === 'starting'
  const busy = starting || tunnel.phase === 'stopping' || pending
  const mode = environment.appProxy?.mode
  if (tunnel.cleanupPending || (!linux && !verified && !enabled && !on && !busy)) {
    return failure || tunnel.error ? <p role="alert" className="node-error">{tunnel.error || failure}</p> : null
  }
  const stale = linux && system && tunnel.system && tunnel.phase === 'error' ? tunnel.stalePort : undefined
  const confirm = confirmation?.version === environment.version && confirmation?.port === stale && !on && !busy
  const submit = async (enable: boolean) => {
    setPending(true)
    setFailure('')
    setConfirmation(undefined)
    try {
      const result = await change(enable, system, confirm ? stale : undefined)
      if (!result.success) setFailure(result.error || t('network.error'))
    } catch { setFailure(t('network.error')) }
    finally { setPending(false) }
  }
  return <div className="device-tunnel" data-phase={tunnel.phase}>
    {linux && mode && <p className="network-region-hint" data-testid="active-routing" data-mode={mode}>
      <strong>{t('policy.mode')} · {t(mode === 'rules' ? 'policy.rules' : 'policy.global')}</strong>
      {' '}{t(mode === 'rules' ? 'policy.rulesHint' : 'policy.globalHint')}
    </p>}
    {(expanded || linux) && !busy && !on && !confirm && <select className="settings-select" aria-label={t(linux ? 'policy.linux' : 'policy.mac')}
      value={system ? 'system' : 'tun'} onChange={e => setSystem(e.target.value === 'system')}>
      <option value="tun">{t(linux ? 'linux.tun' : 'nodes.deviceStart')}</option>
      <option value="system">{t('policy.system')}</option>
    </select>}
    <p className="network-region-hint">{linux && !on && !busy
      ? t(environment.phase !== 'on' ? 'linux.connectFirst' : confirm ? system ? 'linux.systemConsent' : 'linux.tunConsent' : system ? 'linux.systemHint' : 'linux.tunHint')
      : t(on ? tunnel.system ? 'policy.systemOn' : linux ? 'linux.tunOn' : 'nodes.deviceOn'
      : confirm ? system ? 'policy.systemConsent' : 'nodes.deviceConsent'
      : busy ? 'nodes.deviceBusy' : environment.appProxy?.extras ? 'policy.extraHint' : 'nodes.appScope')}</p>
    {(failure || tunnel.error) && <p role="alert" className="node-error">{failure || tunnel.error}</p>}
    <div className="node-tools">
      {confirm && <button className="settings-action" onClick={() => setConfirmation(undefined)}>{t('network.cancel')}</button>}
      {starting ? <button className="settings-action" onClick={() => void window.api.network.cancel()}>{t('network.cancel')}</button>
        : (on || environment.phase === 'on') && <button data-testid="toggle-device-tunnel" className="settings-action"
          disabled={busy || !!environment.stage || (!on && !environment.appProxy?.actualIp)}
          onClick={() => on || confirm ? void submit(!on) : setConfirmation({ version: environment.version, port: stale })}>
          {t(on ? tunnel.system ? 'policy.systemStop' : 'nodes.deviceStop' : confirm ? 'nodes.deviceConfirm' : stale ? 'linux.recover' : system ? 'policy.systemStart' : 'nodes.deviceStart')}
        </button>}
    </div>
  </div>
}
