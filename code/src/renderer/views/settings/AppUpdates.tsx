import { useEffect } from 'react'
import { useI18n } from '../../i18n'
import { useUpdates } from '../../stores/updates'
import type { Image } from '../../tauri/updates'

function size(bytes: number) {
  return (bytes / 1048576).toFixed(1) + ' MiB'
}

export function AppUpdates() {
  const { t } = useI18n()
  const { snapshot, rejected, pending, message, run, cancel } = useUpdates()
  useEffect(() => {
    if (!useUpdates.getState().snapshot) void run({ kind: 'inspect' })
  }, [run])
  const progress = pending?.progress
  const download = pending?.action.kind === 'download' && pending.action.asset
  const latest = snapshot?.catalog?.latest
  const backup = snapshot?.catalog?.backup
  const local = snapshot?.cached.filter(asset => asset.sha256 !== rejected)
  const cached = (asset: Image) => local?.some(item =>
    item.sha256 === asset.sha256 && item.version === asset.version && item.size === asset.size)
  const offer = (asset: Image, recovery = false) => <div className="release-row">
    <div>
      <strong>{t(recovery ? 'release.keep' : 'release.available')} · {asset.version}</strong>
      <p>{size(asset.size)}</p>
    </div>
    <button className="settings-action" disabled={!!pending} onClick={() => void run({ kind: 'download', asset })}>
      {t('release.download')}
    </button>
  </div>

  return <section className="app-updates" data-testid="app-updates">
    <div className="release-row">
      <div>
        <strong style={{ fontSize: 17 }}>TitoraCode{snapshot?.channel === 'preview' && ' Preview'}</strong>
        <p data-testid="app-version">{snapshot && t('release.version', { version: snapshot.current })}</p>
      </div>
      {pending && pending.action.kind !== 'inspect'
        ? <button className="settings-action" disabled={pending.action.kind === 'open'} onClick={cancel}>
          {pending.action.kind === 'open' ? t('release.verifying') : t('terminal.cancel')}
        </button>
        : <button className="settings-action primary" disabled={!!pending}
          onClick={() => void run({ kind: snapshot ? 'check' : 'inspect' })}>
          {t(!snapshot && message ? 'versions.retry' : 'release.check')}
        </button>}
    </div>
    <div className="release-status" role="status">
      {progress?.stage === 'downloading' && download
        ? <>
          <progress max={download.size} value={progress.bytes} />
          {size(progress.bytes)} / {size(download.size)}
        </>
        : progress?.stage === 'checking' ? t('release.checking')
        : progress?.stage === 'verifying' ? t('release.verifying')
        : message ? t(message) : t('release.manual')}
    </div>
    {latest && !cached(latest) && offer(latest)}
    {backup && !cached(backup) && offer(backup, true)}
    {local?.map(asset => <div className="release-row" key={asset.version + asset.sha256}>
      <div>
        <strong>{t(asset.version === snapshot?.current ? 'release.keep' : 'release.local')} · {asset.version}</strong>
        <p>{size(asset.size)}</p>
      </div>
      <button className="settings-action" disabled={!!pending} onClick={() => void run({ kind: 'open', asset })}>
        {t('release.open')}
      </button>
    </div>)}
    {!!local?.length && <p className="release-help">{t(snapshot?.channel === 'stable' ? 'release.stableHelp' : 'release.previewHelp')}</p>}
  </section>
}
