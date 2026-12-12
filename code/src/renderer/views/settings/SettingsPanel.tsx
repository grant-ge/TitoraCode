import { useState, useEffect } from 'react'
import './settings.css'
import { NetworkDetectionPanel } from './NetworkDetectionPanel'
import { useSettingsStore, initialNetworkDefaults } from '../../stores/settings'
import { useNetworkStore } from '../../stores/network'
import { REGION_ENV, type NetworkProfile } from '../../../shared/network'
import { useI18n } from '../../i18n'

/** Redact proxy URL for display: protocol + masked host + port */
function redactProxyUrl(url: string): string {
  if (!url) return ''
  try {
    // Handle protocol URLs: ss://method:pass@host:port, socks5://user:pass@host:port, etc.
    const match = url.match(/^([a-z][a-z0-9+.-]*):\/\/(.+)$/)
    if (!match) return '***'
    const scheme = match[1]
    const rest = match[2]

    // Extract host:port from the end (after last @, or from start if no @)
    const atIdx = rest.lastIndexOf('@')
    const hostPart = atIdx >= 0 ? rest.slice(atIdx + 1) : rest
    // Split host:port (handle IPv6 [::1]:port)
    const hostMatch = hostPart.match(/^\[?([^\]]+)\]?:(\d+)/)
    if (hostMatch) {
      const host = hostMatch[1]
      const port = hostMatch[2]
      // Mask middle of host: abc.example.com → abc.***.com
      const parts = host.split('.')
      const masked = parts.length > 2
        ? `${parts[0]}.${'*'.repeat(3)}.${parts[parts.length - 1]}`
        : `${'*'.repeat(3)}.${parts[parts.length - 1] || '***'}`
      return `${scheme}://***@${masked}:${port}`
    }
    return `${scheme}://***`
  } catch {
    return '***'
  }
}

interface SettingsPanelProps {
  onClose: () => void
}

export function SettingsPanel({ onClose }: SettingsPanelProps) {
  const [activeSection, setActiveSection] = useState<'network' | 'appearance' | 'language' | 'about'>('network')
  const { fontSize, language, theme, setFontSize, setLanguage, setTheme } = useSettingsStore()
  const { t } = useI18n()

  // ESC to close
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [onClose])

  const sections = [
    { id: 'network' as const, label: t('settings.network'), icon: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z' },
    { id: 'appearance' as const, label: t('settings.appearance'), icon: 'M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z' },
    { id: 'language' as const, label: t('settings.language'), icon: 'M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129' },
    { id: 'about' as const, label: t('settings.about'), icon: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
  ]

  return (
    <div style={{ position: 'fixed', inset: 0, zIndex: 100, display: 'flex' }}>
      <div onClick={onClose} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.5)' }} />
      <div className="settings-panel" role="dialog" aria-modal="true" aria-label={t('settings.title')}>
        <div className="settings-sidebar">
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5, padding: '0 8px', marginBottom: 8 }}>{t('settings.title')}</div>
          {sections.map(s => (
            <button
              key={s.id}
              type="button"
              className="settings-nav"
              aria-current={activeSection === s.id ? 'page' : undefined}
              onClick={() => setActiveSection(s.id)}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={s.icon} /></svg>
              {s.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="settings-content">
          <div className="settings-heading">
            <h3 style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-primary)' }}>
              {sections.find(s => s.id === activeSection)?.label}
            </h3>
            <button className="settings-close" onClick={onClose} aria-label={t('settings.close')}>×</button>
          </div>

          {activeSection === 'network' && (
            <NetworkSection />
          )}
          <div className="settings-scroll" hidden={activeSection === 'network'}>
            {activeSection === 'appearance' && (
              <AppearanceSection
                fontSize={fontSize} onFontSizeChange={setFontSize}
                theme={theme} onThemeChange={setTheme}
              />
            )}
            {activeSection === 'language' && (
              <LanguageSection language={language} onChange={setLanguage} />
            )}
            {activeSection === 'about' && (
              <AboutSection />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

// --- Shared styles ---

const focusableInputStyle: React.CSSProperties = {
  width: '100%', padding: '8px 10px', background: 'var(--bg-tertiary)',
  border: '1px solid var(--border)', borderRadius: 6,
  color: 'var(--text-primary)', fontSize: 13, outline: 'none', boxSizing: 'border-box',
  transition: 'border-color 0.15s',
}

const disabledBtnBase: React.CSSProperties = {
  cursor: 'not-allowed', opacity: 0.5,
}

// --- Section Components ---

const REGION_OPTIONS = [
  { id: 'us',   label: '🇺🇸 US East' },
  { id: 'usw',  label: '🇺🇸 US West' },
  { id: 'gb',   label: '🇬🇧 United Kingdom' },
  { id: 'de',   label: '🇩🇪 Germany' },
  { id: 'jp',   label: '🇯🇵 Japan' },
  { id: 'kr',   label: '🇰🇷 Korea' },
  { id: 'sg',   label: '🇸🇬 Singapore' },
  { id: 'hk',   label: '🇭🇰 Hong Kong' },
  { id: 'tw',   label: '🇹🇼 Taiwan' },
  { id: 'au',   label: '🇦🇺 Australia' },
  { id: 'auto', label: '🖥 System (no mask)' },
]

function NetworkSection() {
  const { t } = useI18n()
  const environment = useNetworkStore(s => s.environment)
  const [showProfile, setShowProfile] = useState(false)
  const [draft, setDraft] = useState<NetworkProfile | null>(null)
  type Action = 'save' | 'enable' | 'stop' | 'restore' | 'cancel'
  const [feedback, setFeedback] = useState('')
  const [installPercent, setInstallPercent] = useState<number | null>(null)
  useEffect(() => {
    setInstallPercent(null)
    if (environment.stage === 'preparing') {
      return window.api.tun.onInstallProgress(({ pct }) => setInstallPercent(Math.round(pct * 100)))
    }
  }, [environment.stage])
  const [confirmation, setConfirmation] = useState<Action | null>(null)
  const [lastGood, setLastGood] = useState<NetworkProfile | null>(null)
  useEffect(() => {
    let current = true
    window.api.network.lastGood().then(value => { if (current) setLastGood(value) }).catch(() => {})
    return () => { current = false }
  }, [environment.phase])
  useEffect(() => {
    let mounted = true
    window.api.network.profile().then(profile => {
      if (mounted) setDraft(profile || { proxyUrl: '', tunnelUrl: '', exitIp: '', ...initialNetworkDefaults })
    }).catch(err => { if (mounted) setFeedback(err.message) })
    return () => { mounted = false }
  }, [])
  if (!draft) return <div role="status">{feedback || t('network.loading')}</div>
  const busy = environment.phase === 'connecting' || environment.phase === 'stopping'
  const chooseView = environment.phase === 'off' && environment.detection?.settings.consent === 'enabled'
  const update = (patch: Partial<NetworkProfile>) => {
    setConfirmation(null)
    setDraft({ ...draft, ...patch })
    setFeedback('')
  }
  const apply = async (action: Action, confirmed = false) => {
    setFeedback('')
    setConfirmation(null)
    try {
      if (!confirmed && action !== 'save' && action !== 'cancel' && await window.api.browser.hasWindows()) {
        setConfirmation(action)
        return
      }
      const result = action === 'stop' ? await window.api.tun.stop()
        : action === 'cancel' ? await window.api.network.cancel()
        : action === 'restore' && lastGood ? await window.api.network.enable(lastGood)
        : action === 'save' ? await window.api.network.save(draft)
        : await window.api.network.enable(draft)
      if (action === 'save' && result.success) setFeedback(t('network.saved'))
      if (action === 'restore' && result.success && lastGood) setDraft(lastGood)
      if (!result.success) setFeedback(result.error || t('network.error'))
    } catch (err) { setFeedback((err as Error).message) }
  }
  const canRestore = lastGood && !busy && environment.phase !== 'on' &&
    (environment.phase === 'error' || (Object.keys(lastGood) as (keyof NetworkProfile)[]).some(key => lastGood[key] !== draft[key]))
  const status = environment.stage === 'preparing' && installPercent != null
    ? t('network.installProgress', { percent: String(installPercent) })
    : environment.stage ? t(`network.stage.${environment.stage}`) : t(`network.phase.${environment.phase}`)
  return (
    <div className="network-settings">
      {chooseView && <div className="network-views">
        <button aria-pressed={!showProfile} onClick={() => setShowProfile(false)}>{t('network.phase.off')}</button>
        <button aria-pressed={showProfile} onClick={() => setShowProfile(true)}>{t('detect.profile')}</button>
      </div>}
      {chooseView && !showProfile ? <div className="settings-scroll">
        <NetworkDetectionPanel />
      </div> : <>
        <fieldset className="network-fields" disabled={busy} style={{ border: 0, minWidth: 0, minHeight: 0 }}>
          {!chooseView && <NetworkDetectionPanel />}
          <strong>{t('detect.proxy')}</strong>
          <SettingsGroup title={t('settings.proxyUrl')}>
            <ProxyUrlInput label={t('settings.proxyUrl')} value={draft.proxyUrl} onChange={proxyUrl => update({ proxyUrl })}
              placeholder="socks5://host:port" />
          </SettingsGroup>
          <SettingsGroup title={t('network.tunnelUrl')}>
            <ProxyUrlInput label={t('network.tunnelUrl')} value={draft.tunnelUrl} onChange={tunnelUrl => update({ tunnelUrl })} placeholder="https://…" />
          </SettingsGroup>
          <div className="network-field-pair">
            <SettingsGroup title={t('network.expectedExit')}>
              <FocusInput aria-label={t('network.expectedExit')} value={draft.exitIp} onChange={event => update({ exitIp: event.target.value })} placeholder="203.0.113.1" />
            </SettingsGroup>
            <SettingsGroup title={t('settings.proxyRegion')}>
              <select className="settings-select" aria-label={t('settings.proxyRegion')} value={draft.region} onChange={event => update({ region: event.target.value })}>
                {REGION_OPTIONS.map(region => <option key={region.id} value={region.id}>{region.label}</option>)}
              </select>
              {REGION_ENV[draft.region]?.TZ && <div className="network-region-hint">
                {REGION_ENV[draft.region].TZ} · {REGION_ENV[draft.region].LANG}
              </div>}
            </SettingsGroup>
          </div>
          {window.api.platform === 'darwin' && <ToggleRow label={t('settings.useHelper')} checked={draft.useHelper}
            onChange={useHelper => update({ useHelper })} />}
        </fieldset>
        <div className="network-footer">
          <div className="network-status" data-phase={environment.phase} role="status">
            {status}{environment.phase === 'on' && ` · ${environment.region.toUpperCase()}`}
            {!busy && (feedback || environment.error) && <span>
              {environment.phase === 'on' && feedback && t('network.keptRoute')}{feedback || environment.error}
            </span>}
          </div>
          {confirmation && !busy ? <>
            <div className="network-region-hint">{t('network.browserWarning')}</div>
            <div className="network-actions">
              <button className="settings-action" onClick={() => setConfirmation(null)}>{t('network.cancel')}</button>
              <button className="settings-action primary" onClick={() => void apply(confirmation, true)}>{t('network.proceed')}</button>
            </div>
          </> : <div className="network-actions">
            {environment.phase === 'connecting' && <button className="settings-action" disabled={environment.stage === 'cancelling'} onClick={() => void apply('cancel')}>
              {t('network.cancel')}
            </button>}
            {canRestore && lastGood && <button className="settings-action" onClick={() => void apply('restore')}>
              {t('network.restore', { region: lastGood.region.toUpperCase() })}
            </button>}
            <button className="settings-action primary" disabled={busy || !draft.proxyUrl.trim()} onClick={() => void apply('enable')}>
              {environment.phase === 'on' ? t('network.apply') : t('network.enable')}
            </button>
            {environment.phase === 'off' && <button className="settings-action" disabled={!draft.proxyUrl.trim()} onClick={() => void apply('save')}>
              {t('network.save')}
            </button>}
            {environment.phase === 'on' && <button className="settings-action" onClick={() => void window.api.browser.open('https://browserleaks.com/ip')}>
              {t('network.checkPage')}
            </button>}
            {environment.phase !== 'off' && !busy && <button className="settings-action" onClick={() => void apply('stop')}>
              {t('network.disable')}
            </button>}
          </div>}
        </div>
      </>}
    </div>
  )
}

function AppearanceSection({ fontSize, onFontSizeChange, theme, onThemeChange }: {
  fontSize: number; onFontSizeChange: (v: number) => void
  theme: 'auto' | 'dark' | 'light'; onThemeChange: (v: 'auto' | 'dark' | 'light') => void
}) {
  const { t } = useI18n()
  const {
    notificationsEnabled, setNotificationsEnabled,
    sleepInhibitorEnabled, setSleepInhibitorEnabled
  } = useSettingsStore()
  const themeOptions: { id: 'auto' | 'dark' | 'light'; label: string }[] = [
    { id: 'auto', label: t('settings.themeAuto') },
    { id: 'dark', label: t('settings.themeDark') },
    { id: 'light', label: t('settings.themeLight') },
  ]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <SettingsGroup title={t('settings.theme')}>
        {themeOptions.map(opt => (
          <div
            key={opt.id}
            onClick={() => onThemeChange(opt.id)}
            style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px',
              borderRadius: 6, cursor: 'pointer',
              background: theme === opt.id ? 'var(--accent-subtle)' : 'transparent'
            }}
          >
            <div style={{
              width: 8, height: 8, borderRadius: '50%',
              background: theme === opt.id ? 'var(--accent)' : 'transparent',
              border: theme === opt.id ? 'none' : '2px solid var(--text-muted)'
            }} />
            <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{opt.label}</span>
          </div>
        ))}
      </SettingsGroup>
      <SettingsGroup title={t('settings.terminalFontSize')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <input
            type="range" min={10} max={24} value={fontSize}
            onChange={(e) => onFontSizeChange(Number(e.target.value))}
            style={{ flex: 1 }}
          />
          <span style={{ fontSize: 13, color: 'var(--text-primary)', minWidth: 30 }}>{fontSize}px</span>
        </div>
      </SettingsGroup>
      <SettingsGroup title={t('settings.notifications')}>
        <ToggleRow
          label={t('settings.notificationsEnabled')}
          checked={notificationsEnabled}
          onChange={setNotificationsEnabled}
        />
      </SettingsGroup>
      <SettingsGroup title={t('settings.sleepInhibitor')}>
        <ToggleRow
          label={t('settings.sleepInhibitorEnabled')}
          checked={sleepInhibitorEnabled}
          onChange={setSleepInhibitorEnabled}
        />
      </SettingsGroup>
    </div>
  )
}

function LanguageSection({ language, onChange }: { language: 'auto' | 'zh' | 'en'; onChange: (v: 'auto' | 'zh' | 'en') => void }) {
  const { t } = useI18n()
  const options: { id: 'auto' | 'zh' | 'en'; label: string }[] = [
    { id: 'auto', label: t('settings.languageAuto') },
    { id: 'zh', label: t('settings.languageZh') },
    { id: 'en', label: t('settings.languageEn') },
  ]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <SettingsGroup title={t('settings.languageLabel')}>
        <div style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 12 }}>{t('settings.languageHint')}</div>
        {options.map(opt => (
          <div
            key={opt.id}
            onClick={() => onChange(opt.id)}
            style={{
              display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px',
              borderRadius: 6, cursor: 'pointer',
              background: language === opt.id ? 'var(--accent-subtle)' : 'transparent'
            }}
          >
            <div style={{
              width: 8, height: 8, borderRadius: '50%',
              background: language === opt.id ? 'var(--accent)' : 'transparent',
              border: language === opt.id ? 'none' : '2px solid var(--text-muted)'
            }} />
            <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{opt.label}</span>
          </div>
        ))}
      </SettingsGroup>
    </div>
  )
}

function AboutSection() {
  const { t } = useI18n()
  const [appVersion, setAppVersion] = useState('')
  const [cliVersion, setCliVersion] = useState<string | null>(null)
  const [uploadStatus, setUploadStatus] = useState<'idle' | 'uploading' | 'success' | 'error'>('idle')
  const [checkStatus, setCheckStatus] = useState<'idle' | 'checking' | 'up-to-date'>('idle')

  // CLI version switch state
  const [showVersionList, setShowVersionList] = useState(false)
  const [versions, setVersions] = useState<string[]>([])
  const [versionLoading, setVersionLoading] = useState(false)
  const [versionError, setVersionError] = useState<string | null>(null)
  const [switching, setSwitching] = useState(false)
  const [switchProgress, setSwitchProgress] = useState<{ step: string; progress: number } | null>(null)
  const [toastMsg, setToastMsg] = useState<{ text: string; type: 'success' | 'error' } | null>(null)

  useEffect(() => {
    window.api.app.getVersion().then(setAppVersion)
    window.api.cli.getInfo().then(info => setCliVersion(info.version))
  }, [])

  // Auto-dismiss toast
  useEffect(() => {
    if (!toastMsg) return
    const timer = setTimeout(() => setToastMsg(null), 4000)
    return () => clearTimeout(timer)
  }, [toastMsg])

  const handleSwitchClick = async () => {
    if (showVersionList) {
      setShowVersionList(false)
      return
    }
    setVersionLoading(true)
    setVersionError(null)
    try {
      const list = await window.api.cli.listVersions()
      if (list.length === 0) {
        setVersionError(t('settings.cliVersionFetchFail'))
      } else {
        setVersions(list)
        setShowVersionList(true)
      }
    } catch {
      setVersionError(t('settings.cliVersionFetchFail'))
    } finally {
      setVersionLoading(false)
    }
  }

  const handleSelectVersion = async (version: string) => {
    if (switching) return
    const strip = (v: string) => v.replace(/^v/, '')
    if (strip(version) === strip(cliVersion || '')) return

    setSwitching(true)
    setSwitchProgress(null)
    const unsub = window.api.cli.onInstallProgress((event) => {
      setSwitchProgress(event)
    })
    try {
      const result = await window.api.cli.installVersion(version)
      if (result.success) {
        setCliVersion(version)
        setToastMsg({ text: t('settings.cliSwitchSuccess', { version }), type: 'success' })
        setShowVersionList(false)
      } else {
        setToastMsg({ text: result.error || t('settings.cliSwitchFail'), type: 'error' })
      }
    } catch {
      setToastMsg({ text: t('settings.cliSwitchFail'), type: 'error' })
    } finally {
      unsub()
      setSwitching(false)
      setSwitchProgress(null)
    }
  }

  const handleCheckUpdate = () => {
    setCheckStatus('checking')
    window.api.appUpdate.check()
    // Listen for result — if not-available, show "up to date" briefly
    const unsub = window.api.appUpdate.onStatus((status) => {
      if (status.type === 'not-available') {
        setCheckStatus('up-to-date')
        setTimeout(() => setCheckStatus('idle'), 3000)
      } else if (status.type === 'available' || status.type === 'error') {
        setCheckStatus('idle')
      }
      unsub()
    })
    // Timeout fallback
    setTimeout(() => { setCheckStatus('idle'); unsub() }, 15000)
  }

  const handleUploadLogs = async () => {
    setUploadStatus('uploading')
    try {
      const result = await window.api.log.uploadFile()
      setUploadStatus(result.success ? 'success' : 'error')
    } catch {
      setUploadStatus('error')
    }
    setTimeout(() => setUploadStatus('idle'), 3000)
  }

  const strip = (v: string) => v.replace(/^v/, '')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <SettingsGroup title={t('settings.version')}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', padding: '8px 10px', background: 'var(--bg-tertiary)', borderRadius: 6 }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>TitoraCode</span>
            <span style={{ fontSize: 13, color: 'var(--text-primary)', fontFamily: 'var(--font-mono, monospace)' }}>v{appVersion}</span>
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', background: 'var(--bg-tertiary)', borderRadius: 6 }}>
            <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Claude Code</span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span style={{ fontSize: 13, color: 'var(--text-primary)', fontFamily: 'var(--font-mono, monospace)' }}>{cliVersion ? `v${cliVersion}` : '—'}</span>
              <button
                onClick={handleSwitchClick}
                disabled={versionLoading || switching}
                style={{
                  padding: '2px 8px', background: 'var(--bg-primary)', color: 'var(--text-secondary)',
                  border: '1px solid var(--border)', borderRadius: 4, fontSize: 11,
                  cursor: versionLoading || switching ? 'wait' : 'pointer',
                }}
              >
                {versionLoading ? '...' : switching ? t('settings.cliSwitching') : t('settings.cliSwitch')}
              </button>
            </div>
          </div>
          {versionError && (
            <div style={{ fontSize: 12, color: 'var(--text-error, #e55)', padding: '0 4px' }}>{versionError}</div>
          )}
          {showVersionList && !switching && (
            <div style={{
              border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden',
              background: 'var(--bg-primary)', maxHeight: 200, overflowY: 'auto',
            }}>
              {versions.map((v) => {
                const isCurrent = strip(v) === strip(cliVersion || '')
                return (
                  <div
                    key={v}
                    onClick={() => !isCurrent && handleSelectVersion(v)}
                    style={{
                      padding: '8px 12px', fontSize: 13, display: 'flex', justifyContent: 'space-between',
                      alignItems: 'center', cursor: isCurrent ? 'default' : 'pointer',
                      color: isCurrent ? 'var(--text-muted)' : 'var(--text-primary)',
                      background: isCurrent ? 'var(--bg-tertiary)' : 'transparent',
                      borderBottom: '1px solid var(--border)',
                    }}
                    onMouseEnter={(e) => { if (!isCurrent) e.currentTarget.style.background = 'var(--bg-secondary)' }}
                    onMouseLeave={(e) => { if (!isCurrent) e.currentTarget.style.background = 'transparent' }}
                  >
                    <span style={{ fontFamily: 'var(--font-mono, monospace)' }}>v{v}</span>
                    {isCurrent && <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{t('settings.cliVersionCurrent')}</span>}
                  </div>
                )
              })}
            </div>
          )}
          {switching && switchProgress && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{switchProgress.step}</div>
              <div style={{ height: 3, borderRadius: 2, background: 'var(--border)', overflow: 'hidden' }}>
                <div style={{
                  height: '100%', borderRadius: 2, background: 'var(--accent)',
                  width: `${Math.min(switchProgress.progress * 100, 100)}%`, transition: 'width 0.3s ease',
                }} />
              </div>
            </div>
          )}
          <div style={{ fontSize: 11, color: 'var(--text-muted)', padding: '0 4px' }}>{t('settings.cliVersionHint')}</div>
          <button
            onClick={handleCheckUpdate}
            disabled={checkStatus === 'checking'}
            style={{
              padding: '6px 14px', background: 'var(--bg-tertiary)', color: 'var(--text-primary)',
              border: '1px solid var(--border)', borderRadius: 6, fontSize: 12,
              cursor: checkStatus === 'checking' ? 'wait' : 'pointer', width: '100%',
            }}
          >
            {checkStatus === 'checking' ? t('appUpdate.checking') :
             checkStatus === 'up-to-date' ? `✓ ${t('appUpdate.upToDate')}` :
             t('appUpdate.checkForUpdates')}
          </button>
        </div>
      </SettingsGroup>
      {/* Toast notification */}
      {toastMsg && (
        <div style={{
          position: 'fixed', bottom: 16, right: 16, padding: '10px 16px', borderRadius: 8,
          background: toastMsg.type === 'success' ? 'var(--accent)' : 'var(--text-error, #e55)',
          color: '#fff', fontSize: 13, boxShadow: '0 4px 12px rgba(0,0,0,0.3)', zIndex: 1000,
          maxWidth: 360, animation: 'fadeIn 0.2s ease',
        }}>
          {toastMsg.text}
        </div>
      )}
      <SettingsGroup title={t('settings.diagnostics')}>
        <div style={{ fontSize: 12, color: 'var(--text-muted)', marginBottom: 8 }}>{t('settings.diagnosticsHint')}</div>
        <button
          onClick={handleUploadLogs}
          disabled={uploadStatus === 'uploading'}
          style={{
            padding: '6px 14px', background: 'var(--bg-tertiary)', color: 'var(--text-primary)',
            border: '1px solid var(--border)', borderRadius: 6, fontSize: 12,
            ...(uploadStatus === 'uploading' ? disabledBtnBase : { cursor: 'pointer' }),
          }}
        >
          {uploadStatus === 'uploading' ? t('settings.uploadingLogs') :
           uploadStatus === 'success' ? t('settings.logsUploaded') :
           uploadStatus === 'error' ? t('settings.logsUploadFailed') :
           t('settings.uploadLogs')}
        </button>
      </SettingsGroup>
    </div>
  )
}

function SettingsGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>{title}</div>
      {children}
    </div>
  )
}

function FocusInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      {...props}
      style={{ ...focusableInputStyle, ...props.style }}
      onFocus={(e) => { e.currentTarget.style.borderColor = 'var(--accent)'; props.onFocus?.(e) }}
      onBlur={(e) => { e.currentTarget.style.borderColor = 'var(--border)'; props.onBlur?.(e) }}
    />
  )
}

/** Proxy URL input: shows redacted when blurred, real value when focused */
function ProxyUrlInput({ label, value, onChange, placeholder }: { label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [focused, setFocused] = useState(false)
  return (
    <input
      type="text"
      aria-label={label}
      value={focused ? value : (value ? redactProxyUrl(value) : '')}
      onChange={e => onChange(e.target.value)}
      onFocus={e => { setFocused(true); e.currentTarget.style.borderColor = 'var(--accent)' }}
      onBlur={e => { setFocused(false); e.currentTarget.style.borderColor = 'var(--border)' }}
      placeholder={placeholder}
      style={focusableInputStyle}
    />
  )
}

function ToggleRow({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0' }}>
      <span style={{ fontSize: 13, color: 'var(--text-primary)' }}>{label}</span>
      <button
        type="button" role="switch" aria-checked={checked} aria-label={label}
        onClick={() => onChange(!checked)}
        style={{
          width: 40, height: 22, borderRadius: 11, cursor: 'pointer',
          background: checked ? 'var(--accent)' : 'var(--bg-active)',
          position: 'relative', transition: 'background 0.2s',
        }}
      >
        <span style={{
          width: 18, height: 18, borderRadius: '50%', background: '#fff',
          position: 'absolute', top: 2,
          left: checked ? 20 : 2,
          transition: 'left 0.2s',
        }} />
      </button>
    </div>
  )
}
