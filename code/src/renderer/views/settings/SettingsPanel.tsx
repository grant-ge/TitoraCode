import { ConfirmDialog, Modal } from '../../components/Modal'
import { useState, useEffect } from 'react'
import './settings.css'
import { BrowserSettings } from './BrowserSettings'
import { DesktopSettings } from './DesktopSettings'
import { AppUpdates } from './AppUpdates'
import { CliVersions } from './CliVersions'
import { useSettingsStore } from '../../stores/settings'
import { useProfileEditor } from './useProfileEditor'
import { ProxySettings } from './ProxySettings'
import { NodeMenu } from '../network/NodeMenu'
import { NodePicker } from './NodePicker'
import regions from '../../../shared/regions.json'
import { isSubscription } from '../../../shared/network'
import { useI18n } from '../../i18n'

/** Redact proxy URL for display: protocol + masked host + port */
function redactProxyUrl(url: string): string {
  if (!url) return ''
  try {
    const { protocol, hostname, port } = new URL(url)
    const parts = hostname.split('.')
    const masked = parts.length > 2 ? parts[0] + '.***.' + parts.at(-1) : '***'
    return protocol + '//' + masked + (port ? ':' + port : '') + (isSubscription(url) ? '/••••' : '')
  } catch {
    return '***'
  }
}

interface SettingsPanelProps {
  openCli?: boolean
  onClose: () => void
}

export function SettingsPanel({ onClose, openCli }: SettingsPanelProps) {
  const [activeSection, setActiveSection] = useState<'network' | 'appearance' | 'language' | 'about' | 'cli' | 'desktop' | 'browser'>(openCli ? 'cli' : !window.api.mihomo ? 'appearance' : 'network')
  const { fontSize, language, theme, setFontSize, setLanguage, setTheme } = useSettingsStore()
  const { t } = useI18n()

  const [page, setPage] = useState<'overview' | 'profiles' | 'region' | 'routing' | 'ports' | 'mac'>('profiles')
  const policy = page === 'routing' || page === 'ports' || page === 'mac'
  const network = activeSection === 'network'
  const [visited, setVisited] = useState(activeSection === 'network')
  const [policyDirty, setPolicyDirty] = useState(false)
  const [policyVisited, visitPolicy] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const editor = useProfileEditor(visited)
  const close = () => {
    if (editor.working && editor.dirty) return
    if (editor.confirmation) {
      editor.cancel()
      setActiveSection('network')
    } else if (editor.dirty || policyDirty) setLeaving(true)
    else onClose()
  }
  const resume = () => {
    setLeaving(false)
    setActiveSection('network')
    setPage(policyDirty ? 'routing' : 'profiles')
  }

  const sections = [
    ...(window.api.mihomo ? [{ id: 'network' as const, label: t('settings.network'), icon: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z' }] : []),
    ...(window.api.defaultBrowser ? [{ id: 'browser' as const, label: t('browser.title'), icon: 'M3 4h18v16H3zM3 9h18M6 6.5h1m2 0h1' }] : []),
    { id: 'cli' as const, label: t('versions.title'), icon: 'M3 4h18v16H3z M6 9l3 3-3 3m6 0h5' },
    ...(window.api.system ? [{ id: 'desktop' as const, label: t('desktop.title'), icon: 'M3 4h18v13H3z M12 17v4m-5 0h10 M3 8h18' }] : []),
    { id: 'appearance' as const, label: t('settings.appearance'), icon: 'M12 3v1m0 16v1m9-9h-1M4 12H3m15.364 6.364l-.707-.707M6.343 6.343l-.707-.707m12.728 0l-.707.707M6.343 17.657l-.707.707M16 12a4 4 0 11-8 0 4 4 0 018 0z' },
    { id: 'language' as const, label: t('settings.language'), icon: 'M3 5h12M9 3v2m1.048 9.5A18.022 18.022 0 016.412 9m6.088 9h7M11 21l5-10 5 10M12.751 5C11.783 10.77 8.07 15.61 3 18.129' },
    ...(window.api.updates ? [{ id: 'about' as const, label: t('settings.about'), icon: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z' }] : []),
  ]

  return (
    <Modal title={t('settings.title')} onClose={close}>
      <div className="settings-panel">
        <div className="settings-sidebar">
          <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: 0.5, padding: '0 8px', marginBottom: 8 }}>{t('settings.title')}</div>
          {sections.map(s => (
            <button
              key={s.id}
              type="button"
              className="settings-nav"
              data-testid={'settings-' + s.id}
              aria-current={activeSection === s.id ? 'page' : undefined}
              onClick={() => {
                if (s.id === 'network') setVisited(true)
                if (s.id !== activeSection) editor.cancel()
                setActiveSection(s.id)
              }}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d={s.icon} /></svg>
              {s.label}
            </button>
          ))}
        </div>

        {/* Content */}
        <div className="settings-content">
          <div className="settings-heading">
            {network ? <div className="network-pages" role="group" aria-label={t('settings.network')}>
              {(['overview', 'profiles', 'region', 'routing', 'ports', 'mac'] as const).map(key => {
                if ((key === 'ports' || key === 'mac') && window.api.platform !== 'darwin') return null
                return <button key={key} data-testid={key === 'routing' ? 'settings-policy' : 'network-' + key}
                  aria-pressed={page === key} disabled={editor.loading || editor.working || editor.measuring}
                  onClick={() => {
                    editor.cancel()
                    if (key === 'routing' || key === 'ports' || key === 'mac') visitPolicy(true)
                    if (page === 'overview' && !editor.dirty) void editor.open()
                    setPage(key)
                  }}>
                  {t(key === 'routing' ? 'net.rules' : key === 'ports' ? 'policy.ports' : key === 'mac' ? 'policy.mac' : `net.${key}`)}
                </button>
              })}
            </div> : <h3 style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-primary)' }}>
              {sections.find(s => s.id === activeSection)?.label}
            </h3>}
            <button className="settings-close" onClick={close} aria-label={t('settings.close')}>×</button>
          </div>

          {network && page === 'overview' && <div className="settings-network-page">
            <NodeMenu onSettings={() => {
              if (!editor.dirty) void editor.open()
              setPage('profiles')
            }} />
          </div>}
          {visited && <div className="settings-network-page" hidden={!network || policy || page === 'overview'}>
            <MihomoSection editor={editor} regionOnly={page === 'region'} />
          </div>}
          {policyVisited && <div className="settings-network-page" hidden={!network || !policy}>
            <ProxySettings dirty={setPolicyDirty} visible={network && policy} page={policy ? page : 'routing'} />
          </div>}
          <div className="settings-scroll" hidden={network}>
            {activeSection === 'browser' && <BrowserSettings />}
            {activeSection === 'desktop' && <DesktopSettings />}
            {activeSection === 'cli' && <CliVersions onRegion={window.api.mihomo ? () => {
              setVisited(true)
              setPage('region')
              setActiveSection('network')
            } : undefined} />}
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
              <AppUpdates />
            )}
          </div>
        </div>
      </div>
      {leaving && <ConfirmDialog title={t('profiles.unsaved')} cancel={t('profiles.continue')}
        confirm={t('profiles.discard')} onClose={resume} onConfirm={onClose} pending={editor.working}
        extra={!policyDirty && !editor.active && editor.ready && <button className="settings-action primary"
          disabled={editor.blocked} onClick={async () => {
            if (await editor.apply('save')) onClose()
            else resume()
          }}>{t('network.save')}</button>}>
        <p>{t(policyDirty ? 'policy.leave' : 'profiles.leave')}</p>
      </ConfirmDialog>}
    </Modal>
  )
}

// --- Section Components ---

function RegionSelect({ value, change }: { value: string; change: (id: string) => void }) {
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
    <option value="exit">{t('region.exit')}</option>
    {regions.map(({ id, locale }) =>
      <option key={id} value={id}>{location(id, locale)} · {locale}</option>)}
  </select>
}

function MihomoSection({ editor, regionOnly }: { regionOnly: boolean; editor: ReturnType<typeof useProfileEditor> }) {
  const { t } = useI18n()
  const {
    environment, list, draft: profile, connected, active, busy, locked, blocked, working, loading,
    measuring, setMeasuring, feedback, confirmation, confirm, cancel, open, select,
    update, needsImport, ready, refresh, apply,
    dirty,
  } = editor
  const [manage, setManage] = useState(false)
  useEffect(() => { setManage(false) }, [profile?.key?.id])
  const [advanced, setAdvanced] = useState(false)
  if (!profile) return <div className="settings-scroll">
    <p>{feedback || t('network.loading')}</p>
    {feedback && <button className="settings-action" disabled={working} onClick={() => void open()}>{t('profiles.reload')}</button>}
  </div>
  const choice = profile.choice
  const current = list.items.find(item => item.key.id === list.selected)
  const pendingNode = choice?.relay && choice.relay !== environment.choice?.relay
    ? choice.relay : choice?.nodes !== environment.choice?.nodes ? choice?.nodes : undefined
  const saved = list.items.find(item => item.key.id === profile.key?.id)
  return <div className="network-settings mihomo-settings">
    <fieldset className="network-fields" disabled={locked}>
      {list.items.length > 0 && <div>
        <div className="node-caption">{t('profiles.title')}</div>
        <div className="profile-tools">
          <select data-testid="profile-editor" className="settings-select" aria-label={t('profiles.title')}
            disabled={blocked} value={profile.key?.id ?? ''} onChange={e => select(e.target.value)}>
            {!profile.key && <option value="">{t('profiles.new')}</option>}
            {list.items.map(item => <option key={item.key.id} value={item.key.id}>
              {item.name}{item.key.id === list.selected ? ' · ' + t(connected ? 'profiles.live' : 'profiles.default') : ''}
            </option>)}
          </select>
          {profile.key && !regionOnly && <>
            <button data-testid="profile-add" className="settings-action" disabled={blocked}
              onClick={() => select('')}>＋ {t('profiles.add')}</button>
            <button className="settings-action" disabled={blocked} aria-expanded={manage}
              onClick={() => setManage(!manage)}>{t('profiles.manage')}</button>
          </>}
        </div>
      </div>}
      {regionOnly ? <>
        <SettingsGroup title={t('settings.proxyRegion')}>
          <RegionSelect value={profile.region} change={region => update({ region })} />
        </SettingsGroup>
        {profile.region !== 'auto' && <p className="network-region-hint">
          {profile.region === 'exit' && <>{t(window.api.platform === 'linux' ? 'linux.lookup' : 'region.lookup')} </>}
          {t('region.scope')}
        </p>}
      </> : <>
        {(!profile.key || manage) && <div>
          <label className="node-caption" htmlFor="profile-name">{t('profiles.name')}</label>
          <div className="profile-tools">
            <input id="profile-name" className="settings-input" data-testid="profile-name" maxLength={64} autoComplete="off"
              value={profile.name ?? ''} placeholder={t('profiles.placeholder')} disabled={loading}
              onChange={e => update({ name: e.target.value })} />
            {profile.key && <>
              <button className="settings-action" disabled={blocked}
                onClick={() => select(profile.key!.id)}>{t('profiles.reload')}</button>
              <button data-testid="profile-remove" className="settings-action profile-delete"
                disabled={blocked || active} title={active ? t('profiles.active') : undefined}
                onClick={() => void apply('remove')}>{t('profiles.delete')}</button>
            </>}
        </div>
      </div>}
      <div>
        <div className="node-caption">{t('nodes.source')}</div>
        <div className="subscription-entry">
          <ProxyUrlInput label={t('nodes.source')} placeholder={t('nodes.placeholder')} value={profile.proxyUrl}
            disabled={loading} onChange={proxyUrl => update({ proxyUrl, choice: undefined })} />
          {needsImport && <button className="settings-action" disabled={measuring || !profile.proxyUrl.trim()}
            onClick={() => void refresh()}>{t(loading ? 'network.cancel' : choice ? 'nodes.refresh' : 'nodes.import')}</button>}
        </div>
        {!choice && <p className="network-region-hint">{t('nodes.hint')}</p>}
      </div>
      {choice && <NodePicker choice={choice} disabled={locked || loading}
        onMeasuring={setMeasuring} onChange={choice => update({ choice })} />}
      <details className="node-advanced" open={advanced} onToggle={e => setAdvanced(e.currentTarget.open)}>
        <summary>{t('nodes.advanced')}</summary>
        <fieldset disabled={loading}>
          <SettingsGroup title={t('network.tunnelUrl')}>
            <ProxyUrlInput label={t('network.tunnelUrl')} value={profile.tunnelUrl}
              onChange={tunnelUrl => update({ tunnelUrl, choice: undefined })} placeholder="https://…" />
          </SettingsGroup>
          <div className="network-field-pair">
            <SettingsGroup title={t('network.expectedExit')}>
              <input className="settings-input" aria-label={t('network.expectedExit')} value={profile.exitIp}
                onChange={e => update({ exitIp: e.target.value })} placeholder="203.0.113.1" />
            </SettingsGroup>
          </div>
        </fieldset>
      </details>
      </>}
    </fieldset>
    <div className="network-footer">
      <div className="network-summary">
        <div role="status" className="network-status" data-phase={environment.phase}>
          <span title={[current?.name, environment.choice?.nodes || environment.choice?.relay].filter(Boolean).join(' · ')}>
          {environment.stage ? t(`network.stage.${environment.stage}`) : connected
              ? [t('network.phase.on'), current?.name, environment.choice?.nodes || environment.choice?.relay].filter(Boolean).join(' · ')
              : t(`network.phase.${environment.phase}`)}
          </span>
        </div>
        {(loading || feedback || environment.error || dirty) && <p className="network-feedback" role="status">
          {loading ? t('nodes.importing') : feedback || environment.error || (connected && pendingNode
            ? <span className="pending-node" title={pendingNode}>{t('nodes.draft')} · {pendingNode}</span>
            : t('profiles.unsaved'))}
        </p>}
      </div>
      {confirmation ? <>
        <p className="network-region-hint">{confirmation.type === 'remove' && <strong>{saved?.name} · </strong>}{t(confirmation.type === 'remove' ? 'profiles.deleteConfirm'
          : confirmation.type === 'discard' ? 'profiles.discardConfirm' : 'network.browserWarning')}</p>
        <div className="network-actions">
          <button className="settings-action" onClick={cancel}>{t('network.cancel')}</button>
          <button className="settings-action primary" data-testid="profile-confirm" disabled={busy || working} onClick={confirm}>
            {t(confirmation.type === 'remove' ? 'profiles.delete' : confirmation.type === 'discard' ? 'profiles.discard' : 'network.proceed')}</button>
        </div>
      </> : <div className="network-actions">
        {!active && !busy && <button data-testid="profile-save" className="settings-action" disabled={blocked || !ready} onClick={() => void apply('save')}>{t('network.save')}</button>}
        {environment.phase === 'connecting' && <button className="settings-action" onClick={() => void window.api.network.cancel()}>{t('network.cancel')}</button>}
        {!busy && environment.phase !== 'off' && <button className="settings-action" disabled={blocked}
          onClick={() => void apply('stop')}>{t('network.disable')}</button>}
        {!busy && <button className="settings-action primary" disabled={blocked || !ready || (active && !dirty)}
          data-testid="profile-enable" onClick={() => void apply('enable')}>
          {t(active ? 'nodes.apply' : connected ? 'profiles.switch' : dirty ? 'nodes.saveConnect' : 'nodes.connect')}
        </button>}
      </div>}
    </div>
  </div>
}

function AppearanceSection({ fontSize, onFontSizeChange, theme, onThemeChange }: {
  fontSize: number; onFontSizeChange: (v: number) => void
  theme: 'auto' | 'dark' | 'light'; onThemeChange: (v: 'auto' | 'dark' | 'light') => void
}) {
  const { t } = useI18n()
  const themeOptions: { id: 'auto' | 'dark' | 'light'; label: string }[] = [
    { id: 'auto', label: t('settings.themeAuto') },
    { id: 'dark', label: t('settings.themeDark') },
    { id: 'light', label: t('settings.themeLight') },
  ]
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 24 }}>
      <SettingsGroup title={t('settings.theme')}>
        {themeOptions.map(opt => (
          <label className="settings-option" key={opt.id}>
            <input type="radio" name="theme" checked={theme === opt.id} onChange={() => onThemeChange(opt.id)} />
            {opt.label}
          </label>
        ))}
      </SettingsGroup>
      <SettingsGroup title={t('settings.terminalFontSize')}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <input
            type="range" aria-label={t('settings.terminalFontSize')} min={10} max={24} value={fontSize}
            onChange={(e) => onFontSizeChange(Number(e.target.value))}
            style={{ flex: 1 }}
          />
          <span style={{ fontSize: 13, color: 'var(--text-primary)', minWidth: 30 }}>{fontSize}px</span>
        </div>
        <pre className="terminal-sample" style={{ fontSize }}>studio % git status</pre>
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
          <label className="settings-option" key={opt.id}>
            <input type="radio" name="language" checked={language === opt.id} onChange={() => onChange(opt.id)} />
            {opt.label}
          </label>
        ))}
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

/** Proxy URL input: shows redacted when blurred, real value when focused */
function ProxyUrlInput({ label, value, onChange, placeholder, disabled }: { disabled?: boolean; label: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const [focused, setFocused] = useState(false)
  return (
    <input
      type="text"
      aria-label={label}
      disabled={disabled}
      autoComplete="off"
      spellCheck={false}
      value={focused ? value : (value ? redactProxyUrl(value) : '')}
      onChange={e => onChange(e.target.value)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
      placeholder={placeholder}
      className="settings-input"
    />
  )
}
