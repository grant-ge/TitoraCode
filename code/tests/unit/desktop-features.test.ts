import { afterEach, expect, it, vi } from 'vitest'
import { invoke } from '@tauri-apps/api/core'
import { readFileSync } from 'node:fs'
import windows from '../../src-tauri/tauri.windows.conf.json'
import windowsAssets from '../../src-tauri/tauri.windows-bundle.conf.json'
import linux from '../../src-tauri/tauri.linux.conf.json'
import assets from '../../src-tauri/tauri.mihomo.conf.json'
import stable from '../../src-tauri/tauri.stable.conf.json'
import manifest from '../../build/mihomo-resources.json'
import targets from '../../build/desktop-targets.json'

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(), Channel: class {} }))
vi.mock('../../src/renderer/main', () => ({}))
vi.mock('../../src/renderer/i18n', () => ({ getT: () => (key: string) => key, getLanguage: () => 'en' }))

// Exercise the actual entry point for each host. A new API must be classified
// here even if it only appears on one platform. Native behavior is tested by
// the desktop smoke suites, not by these simulated host_info responses.
const shared = {
  pty: 'create sessions cwd write resize kill killAll subscribe consumed onExit',
  chat: 'list create loadHistory rename delete send cancel onStream onEnd onListChanged',
  session: 'list page search delete clearAll',
  cli: 'getInfo choose diagnose',
  shell: 'selectDirectory openExternal openPath showItemInFolder',
  menu: 'onNewTab onCloseTab onSwitchTab onOpenFolder',
  git: 'getBranch',
  clipboard: 'writeText saveImage',
  fs: 'isDirectory directoryPage closeDirectory preview',
  log: 'error',
  network: 'service access policy share copy stop testConnectivity traffic state profiles switchProfile remove profile enable save cancel onChange',
  nodes: 'get import measure cancel select resume',
  deviceRoute: '',
}
const withNetwork = { browser: 'open openEmpty newWindow show instances stop remove hasWindows closeAll', deviceTunnel: '' }
const macOnly = {
  updates: 'run cancel',
  cliVersions: 'list change cancel',
  login: 'start cancel',
  system: 'menu loginItem acknowledge',
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it.each(Object.values(targets))('checks the $platform desktop API against the shared feature list', async target => {
  vi.resetModules()
  vi.stubGlobal('window', {})
  const { platform, network, macIntegration: mac } = target
  vi.mocked(invoke).mockResolvedValueOnce({
    platform, mihomo: network, tunnelCapable: network, appUpdates: mac, cliVersions: mac, canSetDefaultBrowser: true,
  })
  await import('../../src/renderer/tauri/entry')
  expect(invoke).toHaveBeenCalledWith('host_info')
  const features = { ...shared, defaultBrowser: 'check set', ...(network && withNetwork), ...(mac && macOnly) }
  const methods = Object.entries(window.api).flatMap(([key, value]) => {
    if (typeof value === 'function') return [key]
    if (!value || typeof value !== 'object') return []
    return Object.entries(value).filter(([, method]) => typeof method === 'function').map(([name]) => key + '.' + name)
  })
  expect(methods.sort()).toEqual(Object.entries(features).flatMap(([key, names]) =>
    names ? names.split(' ').map(name => key + '.' + name) : [key]).sort())
  await window.api.cli.choose('claude', false)
  expect(invoke).toHaveBeenLastCalledWith('cli_choose', { engine: 'claude', reset: false })
  await window.api.cli.diagnose('codex')
  expect(invoke).toHaveBeenLastCalledWith('cli_diagnose', { engine: 'codex' })
  await window.api.defaultBrowser!.check()
  expect(invoke).toHaveBeenLastCalledWith('browser_default', { set: false })
  await window.api.defaultBrowser!.set()
  expect(invoke).toHaveBeenLastCalledWith('browser_default', { set: true })
  if (network) {
    expect(window.api.mihomo).toBe(true)
    for (const system of [true, false]) {
      await window.api.deviceRoute(true, system)
      expect(invoke).toHaveBeenLastCalledWith('network_tunnel', { enabled: true, system })
    }
  }
})

it('only offers the macOS default browser action in a capable bundle', async () => {
  vi.resetModules()
  vi.stubGlobal('window', {})
  vi.mocked(invoke).mockResolvedValueOnce({ platform: 'darwin', canSetDefaultBrowser: false })
  await import('../../src/renderer/tauri/entry')
  expect(window.api.defaultBrowser).toBeUndefined()
  const plist = readFileSync('src-tauri/' + stable.bundle.macOS.infoPlist, 'utf8')
  expect(plist).toContain('<key>CFBundleURLSchemes</key>')
  expect(plist.match(/<string>https?<\/string>/g)).toEqual(['<string>http</string>', '<string>https</string>'])
  expect(plist).not.toContain('CFBundleDocumentTypes')
})

it('ships the proxy core, desktop dependencies and the matching privileged helper', () => {
  expect(targets['linux-x64'].network).toBe(true)
  expect(targets['darwin-arm64'].network).toBe(true)
  expect(targets['win32-x64'].network).toBe(true)
  expect(windows.productName).toBe('TitoraCode')
  expect(windows.bundle.windows.nsis.installMode).toBe('perMachine')
  expect(windowsAssets.bundle.resources['../dist/tauri-assets/windows/']).toBe('windows/')
  const route = readFileSync('helper/windows/Route.cs', 'utf8')
  expect(route).toContain(manifest['windows-amd64'].toUpperCase())
  const hooks = readFileSync('src-tauri/' + windows.bundle.windows.nsis.installerHooks, 'utf8')
  expect(hooks).toContain('titora-desktop.exe" --browser "%1"')
  expect(hooks).toContain('NSIS_HOOK_PREUNINSTALL')
  for (const config of [assets, stable, windowsAssets]) {
    expect(config.bundle.resources['../dist/tauri-assets/mihomo/']).toBe('mihomo/')
  }
  const deb = linux.bundle.linux.deb
  expect(linux.productName).toBe('TitoraCode')
  expect(linux.app.windows[0].title).toBe('TitoraCode')
  expect(deb.conflicts).toContain('titora-code-preview')
  expect(deb.replaces).toContain('titora-code-preview')
  expect(deb.depends).toEqual(expect.arrayContaining([
    'curl', 'ca-certificates', 'libsecret-tools', 'python3-gi',
    'gir1.2-gtk-3.0', 'gir1.2-webkit2-4.1', 'gsettings-desktop-schemas', 'pkexec', 'iproute2', 'tzdata',
  ]))
  const launcher = readFileSync('src-tauri/' + deb.files['/usr/share/applications/titora-browser.desktop'], 'utf8')
  expect(launcher).toContain('Exec=/usr/bin/titora-desktop --browser %u')
  expect(launcher).toContain('MimeType=x-scheme-handler/http;x-scheme-handler/https;')
  const helper = deb.files['/usr/lib/titora-code/route']
  expect(readFileSync('src-tauri/' + helper, 'utf8')).toContain('DIGEST = "' + manifest['linux-amd64'] + '"')
})
