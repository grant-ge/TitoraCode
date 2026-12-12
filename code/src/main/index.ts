import * as dns from 'dns'
// Force IPv4-first to prevent IPv6 bypassing TUN proxy
dns.setDefaultResultOrder('ipv4first')

import log from './logger'
import { app, BrowserWindow, ipcMain, shell, dialog, Menu, session, nativeImage, clipboard, Notification, powerMonitor, powerSaveBlocker } from 'electron'
import { join, resolve, normalize, delimiter, sep } from 'path'
import { existsSync, mkdirSync } from 'fs'
import { access, stat, writeFile } from 'fs/promises'
import { promisify } from 'util'
import { setTimeout as delayFor } from 'node:timers/promises'
import { execFile } from 'child_process'
import * as os from 'os'
import { closeDirectories, closeDirectory, directoryPage, readPreview } from './workspace-files'
import { OutputChannel } from './pty/output-channel'
import { PtyManager } from './pty/pty-manager'
import { buildCleanEnv, buildBasePath, DEFAULT_REGION_ENV } from './utils/clean-env'
import { PtyOutputMonitor, type PtyActivityEvent } from './pty/pty-output-monitor'
import { CliManager } from './cli/cli-manager'
import { ToolsManager } from './tools/tools-manager'
import { checkForAppUpdate, downloadAppUpdate, installAppUpdate, onUpdateStatus } from './updater'
import { Analytics } from './analytics'
import { ErrorReporter } from './error-reporter'
import { SessionRecorder } from './session/session-recorder'
import { getDeviceId } from './subscription/device-id'
import { fetchSubscription, detectRegion } from './proxy/subscription'
import { parseProxyUrl } from './proxy/sing-box-config'
import { defaultDetection, type DetectionSettings } from '../shared/detection'
import { NetworkMonitor } from './proxy/network-monitor'
import { resolveEnvironment, validateDetection } from './proxy/environment-resolver'
import { detectNetwork } from './proxy/network-detector'
import { NetworkController } from './proxy/network-controller'
import { readNetworkPreferences, saveNetworkPreferences, validateNetworkProfile, type NetworkPreferences } from './proxy/network-preferences'
import { REGION_ENV, type NetworkProfile, type NetworkStage } from '../shared/network'
import { SingBoxManager } from './proxy/sing-box-manager'
import { StatsCollector } from './stats/stats-collector'
import { BrowserInterceptor } from './browser/browser-interceptor'
import { openBrowserWindow, openBrowserEmpty, closeAllBrowserWindows, getAllBrowserWindows } from './browser/browser-window'
import { ChatStore } from './chat/chat-store'
import { ChatManager } from './chat/chat-manager'
import { registerChatIPC, unregisterChatIPC } from './chat/chat-ipc'

// Disable IPv6 in Chromium to prevent IPv6 traffic bypassing TUN proxy
app.commandLine.appendSwitch('disable-ipv6')
// Set Chromium locale to en-US — prevents Chinese locale leaking through internal pages
// Per-window locale is further refined via JS injection based on actual region
app.commandLine.appendSwitch('lang', 'en-US')

// TEMP DIAGNOSTIC: macOS 26 (Tahoe) ARM64 triggers a deterministic V8 W^X /
// JIT EXC_BREAKPOINT (SIGTRAP) crash in some Electron apps (see
// electron/electron#49522). Forced ON for now to confirm whether the crash is
// the JIT path — set INKESS_JITLESS=0 to opt back out. JS runs slower here.
if (process.env.INKESS_JITLESS !== '0') {
  app.commandLine.appendSwitch('js-flags', '--jitless')
  log.info('[startup] V8 JIT disabled (--jitless) [diagnostic default ON]')
}

process.on('uncaughtException', (err) => log.error('Uncaught:', err))
process.on('unhandledRejection', (reason) => log.error('Unhandled:', reason))

/**
 * E2E test mock mode. When INKESS_MOCK_MODE=true, TUN/CLI
 * IPC handlers return mock responses so Playwright tests can reach the
 * terminal and chat UI without changing system routes.
 *
 * NEVER set in production — only via E2E test harness env vars.
 */
const MOCK_MODE = process.env.INKESS_MOCK_MODE === 'true'
if (MOCK_MODE) log.info('[startup] MOCK_MODE enabled — IPC handlers will return mock data')

let mainWindow: BrowserWindow | null = null
const ptyManager = new PtyManager()
const terminalSessions = new Map<string, {
  channel: OutputChannel
  cwd: string
  environmentVersion: number
  region: string
  environmentKey: string
  timeZone: string
  exited: boolean
  exitCode?: number
}>()
const ptyMonitor = new PtyOutputMonitor()
const cliManager = new CliManager('claude')
const codexManager = new CliManager('codex')
const cliManagers = { claude: cliManager, codex: codexManager } as const
type CliEngine = keyof typeof cliManagers
function pickCliManager(engine: unknown): CliManager {
  return engine === 'codex' ? codexManager : cliManager
}
const chatStore = new ChatStore(app.getPath('userData'), '')  // cliVersion patched after app-ready
let chatManager: ChatManager | null = null
const toolsManager = new ToolsManager()
const analytics = new Analytics()
const errorReporter = new ErrorReporter()
const sessionRecorder = new SessionRecorder()
const singBoxManager = new SingBoxManager()
// Clean up any stale tunnel processes from previous crashes
const startupCleanup = MOCK_MODE ? Promise.resolve() : singBoxManager.cleanupStaleProcesses().catch(err => {
  log.warn('[startup] Failed to clean up stale tunnel processes:', err)
})
// Subscribe to helper events before the first connection. This means
// the moment sing-box starts (or the helper bounces) we get a push and
// avoid relying on the 5s renderer poll.
if (!MOCK_MODE) void singBoxManager.reconcileStatus().catch(() => { /* ignored — helper may not be installed yet */ })
// Forward tunnel status updates to renderer for the StatusBar network
// indicator. This fires on startTun success, stop, and every connectivity
// test — the renderer uses it to keep its cached latency / exit IP fresh.
singBoxManager.onStatus((update) => {
  safeSend('tun:statusUpdate', update)
})
const statsCollector = new StatsCollector()
const browserInterceptor = new BrowserInterceptor()

/** Safely send to renderer, swallowing errors if window is destroyed */
function safeSend(channel: string, ...args: unknown[]): void {
  try {
    mainWindow?.webContents.send(channel, ...args)
  } catch {
    // Window may be destroyed during long-running operations
  }
}

/** Validate that a path is an existing directory (guards pty:create and git:getBranch) */
async function isValidDirectory(path: string): Promise<boolean> {
  try {
    const resolved = resolve(normalize(path))
    return (await stat(resolved)).isDirectory()
  } catch {
    return false
  }
}

function createWindow(): void {
  // Set dock/taskbar icon (especially needed in dev mode)
  if (process.platform === 'darwin') {
    const iconPath = join(__dirname, '../../resources/icon-512.png')
    try {
      const icon = nativeImage.createFromPath(iconPath)
      if (!icon.isEmpty()) app.dock?.setIcon(icon)
    } catch { /* icon file may not exist in some builds */ }
  }

  mainWindow = new BrowserWindow({
    title: 'TitoraCode',
    width: 1100,
    height: 700,
    minWidth: 800,
    minHeight: 500,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
    backgroundColor: '#191919',
    icon: join(__dirname, '../../resources/icon-256.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      additionalArguments: [
        ...(app.isPackaged && process.platform === 'darwin' && process.arch === 'arm64' ? ['--bundled-clis'] : []),
        `--platform=${process.platform}`,
        `--homedir=${os.homedir()}`
      ]
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    log.info('Loading renderer URL:', process.env.ELECTRON_RENDERER_URL)
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    const filePath = join(__dirname, '../renderer/index.html')
    log.info('Loading renderer file:', filePath)
    mainWindow.loadFile(filePath)
  }

  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
    log.error(`Renderer failed to load: ${errorCode} ${errorDescription} URL: ${validatedURL}`)
  })

  const window = mainWindow
  window.on('unresponsive', () => log.warn('Workspace unresponsive', window.webContents.getOSProcessId()))
  window.webContents.on('render-process-gone', (_event, details) => {
    log.error('Workspace renderer exited', details.reason, details.exitCode)
    closeDirectories()
    previewRequest?.abort.abort()
    for (const { channel } of terminalSessions.values()) channel.detach()
    if (_quitState !== 'idle' || window.isDestroyed() || details.reason === 'clean-exit') return
    void dialog.showMessageBox(window, {
      type: 'error', message: 'TitoraCode workspace closed unexpectedly.',
      detail: 'Reload to reconnect to your terminals.', buttons: ['Reload', 'Close'], cancelId: 1,
    }).then(({ response }) => {
      if (window.isDestroyed()) return
      if (response === 0) window.reload()
      else window.close()
    })
  })
  mainWindow.webContents.on('did-finish-load', () => {
    log.info('Renderer finished loading')
  })

  mainWindow.webContents.on('console-message', (_event, level, message) => {
    if (level >= 2) {
      log.warn(`[Renderer Console] ${message}`)
    } else {
      log.info(`[R] ${message}`)
    }
  })

  // Prevent Electron from navigating to file:// URLs on drag & drop
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault())

  mainWindow.on('closed', () => {
    monitor.stop()
    mainWindow = null
  })

  mainWindow.on('focus', () => { isWindowFocused = true })
  mainWindow.on('blur', () => { isWindowFocused = false })
}

// IPC: CLI Manager
//
// IPC handlers accept an optional `engine: 'claude' | 'codex'` parameter
// (defaults to 'claude' for backward compatibility with existing callers).
ipcMain.handle('cli:getInfo', (_event, engine?: CliEngine) => {
  if (MOCK_MODE) return { installed: true, path: '/usr/bin/claude', version: '2.1.98', engine: engine || 'claude' }
  return pickCliManager(engine).getInfo()
})

ipcMain.handle('cli:install', async (_event, engine?: CliEngine) => {
  const mgr = pickCliManager(engine)
  try {
    await mgr.install((step, progress) => {
      safeSend('cli:installProgress', { step, progress, engine: mgr.engine })
    })
    analytics.track('cli_install', { engine: mgr.engine })
    statsCollector.logEvent('cli:install')
    return { success: true }
  } catch (err) {
    log.error(`CLI[${mgr.engine}] install failed:`, err)
    return { success: false, error: (err as Error).message }
  }
})

ipcMain.handle('cli:listVersions', async (_event, engine?: CliEngine) => {
  return pickCliManager(engine).listVersions()
})

ipcMain.handle('cli:installVersion', async (_event, version: string, engine?: CliEngine) => {
  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    return { success: false, error: 'Invalid version format' }
  }
  const mgr = pickCliManager(engine)
  try {
    await mgr.installVersion(version, (step, progress) => {
      safeSend('cli:installProgress', { step, progress, engine: mgr.engine })
    })
    analytics.track('cli_switch_version', { version, engine: mgr.engine })
    statsCollector.logEvent('cli:installVersion')
    return { success: true }
  } catch (err) {
    log.error(`CLI[${mgr.engine}] installVersion failed:`, err)
    return { success: false, error: (err as Error).message }
  }
})

// IPC: Tools Manager
ipcMain.handle('tools:getInfo', () => {
  return toolsManager.getInfo()
})

ipcMain.handle('tools:isAllInstalled', () => {
  if (MOCK_MODE) return true
  return toolsManager.isAllInstalled()
})

ipcMain.handle('tools:install', async () => {
  try {
    await toolsManager.install((step, progress) => {
      safeSend('tools:installProgress', { step, progress })
    })
    analytics.track('tools_install')
    return { success: true }
  } catch (err) {
    log.error('Tools install failed:', err)
    return { success: false, error: (err as Error).message }
  }
})

// IPC: TUN proxy (sing-box)
ipcMain.handle('tun:getInfo', async () => {
  if (MOCK_MODE) return {
    mode: 'mock', tunRunning: network.state.phase === 'on', installed: true,
    lastError: null, internetReachable: true, latencyMs: 42,
  }
  return await singBoxManager.getInfoFresh()
})

/**
 * Quick probe: can we reach the internet through this SOCKS5/HTTP proxy
 * directly (no tunnel)? Runs BEFORE TUN starts, so the probe uses the
 * normal physical interface — no routing conflict with sing-box.
 *
 * Uses curl because Node's fetch doesn't support SOCKS5 proxy natively.
 * Timeout is aggressive (8s) — we're just checking if the TCP path works,
 * not benchmarking. Returns true if cloudflare trace returns HTTP 200.
 */
async function probeDirectProxy(proxyUrl: string, signal: AbortSignal): Promise<boolean> {
  try {
    const { execFile } = await import('child_process')
    const { promisify } = await import('util')
    const exec = promisify(execFile)
    const { stdout } = await exec('curl', [
      '-sS', '--proxy', proxyUrl,
      '--max-time', '8',
      '-o', '/dev/null',
      '-w', '%{http_code}',
      'https://www.cloudflare.com/cdn-cgi/trace',
    ], { timeout: 10000, signal })
    const ok = stdout.trim() === '200'
    log.info(`[probeDirectProxy] HTTP ${stdout.trim()} → ${ok ? 'OK' : 'FAIL'}`)
    return ok
  } catch (err) {
    log.info('[probeDirectProxy] direct check failed')
    return false
  }
}

/**
 * Shared startup flow used by both tun:startTun and tun:reconnect IPC
 * handlers. Validates the proxy URL, resolves the tunnel subscription (if
 * any), picks the best tunnel node, and starts sing-box. Throws on failure
 * so callers can do their own error reporting / IPC return value.
 */
async function prepareTunnel(proxyUrl: string, tunnelUrl: string, signal: AbortSignal) {
  if (typeof proxyUrl !== 'string' || proxyUrl.length > 500 || proxyUrl.length < 5) {
    log.error(`[startTun] invalid proxy URL (len=${proxyUrl?.length})`)
    throw new Error('Invalid proxy URL')
  }
  log.info(`[startTun] url: ${proxyUrl?.replace(/:\/\/.*@/, '://***@').replace(/:\/\/([^/]+)/, '://***.***:***')}`)

  // Resolve tunnel subscription → pick best node
  let tunnelOutbound: import('./proxy/sing-box-config').SingBoxOutbound | undefined
  if (tunnelUrl && typeof tunnelUrl === 'string' && tunnelUrl.length > 5) {
    try {
      log.info(`[startTun] fetching tunnel subscription...`)
      const nodes = await fetchSubscription(tunnelUrl, 15000, signal)
      const tunnelNode = nodes.find(n => n.type === 'hysteria2')
        || nodes.find(n => n.type === 'vless')
        || nodes.find(n => n.type === 'trojan')
        || nodes.find(n => n.type === 'ss')
      if (tunnelNode) {
        tunnelOutbound = parseProxyUrl(tunnelNode.raw || tunnelNode.url)
        log.info(`[startTun] tunnel node: ${tunnelNode.name} (${tunnelNode.type}, ${tunnelNode.server})`)
      } else {
        log.warn(`[startTun] no usable tunnel node found in ${nodes.length} nodes`)
      }
    } catch (tunnelErr) {
      log.error(`[startTun] tunnel subscription failed:`, (tunnelErr as Error).message)
    }
  }

  signal.throwIfAborted()
  return tunnelOutbound
}

async function startTunInternal(proxyUrl: string, tunnelOutbound: Awaited<ReturnType<typeof prepareTunnel>>,
  useHelper: boolean, signal: AbortSignal): Promise<string> {
  // ─── Smart tunnel fallback ───────────────────────────────────────
  // When a tunnel is available, try direct SOCKS5 first (faster, lower
  // latency). Only fall back to the chain (tunnel → SOCKS5) if direct
  // fails. This probe runs BEFORE TUN starts, so it uses the normal
  // physical interface — no routing conflict.
  //
  // Direct SOCKS5 is ~600ms warm RTT vs chain ~700-2000ms with high
  // variance. The tunnel exists solely as GFW protection; when GFW
  // isn't interfering, it's pure overhead.
  signal.throwIfAborted()
  if (tunnelOutbound) {
    log.info(`[startTun] smart fallback: probing direct SOCKS5 before deciding mode...`)
    const directOk = await probeDirectProxy(proxyUrl, signal)
    signal.throwIfAborted()
    if (directOk) {
      log.info(`[startTun] direct SOCKS5 works → skipping tunnel (faster)`)
      tunnelOutbound = undefined
      singBoxManager.setTunnelOutbound(undefined)
    } else {
      log.info(`[startTun] direct SOCKS5 failed → using tunnel (GFW protection)`)
      singBoxManager.setTunnelOutbound(tunnelOutbound)
    }
  } else {
    singBoxManager.setTunnelOutbound(undefined)
  }

  signal.throwIfAborted()
  await singBoxManager.startTun(proxyUrl, { useHelper })
  log.info(`[startTun] success`)
  statsCollector.logEvent('tun:start')

  // Start interface monitor — alert renderer if external VPN detected
  singBoxManager.startInterfaceMonitor((newInterfaces) => {
    log.warn(`[startTun] external TUN detected: ${newInterfaces.join(', ')}`)
    safeSend('tun:interfaceAlert', { interfaces: newInterfaces })
  })
  return JSON.stringify([proxyUrl, tunnelOutbound])
}

// IPC: Helper daemon management (macOS privileged helper for password-free TUN)
ipcMain.handle('helper:status', async () => {
  const installer = singBoxManager.helperInstaller
  if (!installer) return { installed: false, running: false, version: null, platform: 'unsupported' }
  const installed = installer.isInstalled()
  if (!installed) return { installed: false, running: false, version: null }
  try {
    const info = await singBoxManager.helperClient.getInfo()
    return { installed: true, running: info.ok, version: info.version || null }
  } catch {
    return { installed: true, running: false, version: null }
  }
})

ipcMain.handle('helper:install', async () => {
  const installer = singBoxManager.helperInstaller
  if (!installer) return { success: false, error: 'Helper is only supported on macOS' }
  try {
    await installer.install()
    await installer.waitForHelper(8000)
    return { success: true }
  } catch (err) {
    return { success: false, error: (err as Error).message }
  }
})

ipcMain.handle('helper:uninstall', async () => {
  const installer = singBoxManager.helperInstaller
  if (!installer) return { success: false, error: 'Helper is only supported on macOS' }
  try {
    await installer.uninstall()
    return { success: true }
  } catch (err) {
    return { success: false, error: (err as Error).message }
  }
})

ipcMain.handle('tun:testConnectivity', async (_event, exitIp?: string, manual = false) => {
  if (network.state.phase !== 'on') return { success: false, error: 'Network unavailable' }
  if (MOCK_MODE) return { success: true, latency: 42, actualIp: '1.2.3.4' }
  const result = await singBoxManager.testConnectivity(exitIp, manual)
  if (!result.success) {
    errorReporter.reportBizError('tun_connectivity', result.error || 'Connectivity test failed', {
      deviceId: getDeviceId(),
      expectedIp: exitIp,
      actualIp: result.actualIp,
      singboxLog: singBoxManager.readRecentLog(),
    })
  }
  return result
})

ipcMain.handle('tun:diagnostics', async () => {
  return singBoxManager.runDiagnostics()
})

/**
 * Lightweight liveness check: returns true if sing-box has moved real bytes
 * recently (parsed from its own log). Used by the renderer to avoid restarting
 * a tunnel that's actually working when external probes (cloudflare etc.) are
 * being throttled.
 */
ipcMain.handle('tun:recentActivity', (_event, windowMs?: number) => {
  if (MOCK_MODE) return { successes: 99, failures: 0 }
  return singBoxManager.recentOutboundActivity(typeof windowMs === 'number' ? windowMs : 30000)
})

// IPC: Proxy settings (stored in main process, applied to PTY env on create)
/** Region → environment variable overrides (timezone, locale, LC_CTYPE) */


/** Validate and sanitize proxy settings from renderer */
// Resolve proxy URL: if it's a subscription URL (https://), fetch and return first usable node
const ALLOWED_PROXY_PROTOCOLS = ['socks5:', 'socks:', 'http:', 'https:']
async function resolveProxyUrl(url: string, signal: AbortSignal) {
  if (typeof url !== 'string' || !url) return { resolved: url, isSubscription: false }

  // Distinguish proxy URL from subscription URL:
  // - Proxy URL: socks5://..., http://user:pass@host:port (has userinfo or non-http protocol)
  // - Subscription URL: https://panel.xxx/api/sub/... (no userinfo, https)
  const isDirectProxy = !/^https?:\/\//i.test(url) || (() => {
    try {
      const parsed = new URL(url)
      return !!parsed.username || (!!parsed.port && parsed.pathname === '/' && !parsed.search)
    } catch { return false }
  })()

  if (isDirectProxy) {
    try {
      const proto = new URL(url).protocol
      if (!ALLOWED_PROXY_PROTOCOLS.includes(proto)) {
        log.warn(`[resolveUrl] unsupported protocol: ${proto}`)
        return { resolved: '', isSubscription: false, error: `Unsupported proxy protocol: ${proto} (only SOCKS5/HTTP supported)` }
      }
    } catch {
      // Not a valid URL — could be host:port, let it pass
    }
    log.info(`[resolveUrl] direct proxy URL, using directly`)
    return { resolved: url, isSubscription: false }
  }

  // Subscription URL — fetch and filter usable nodes only
  try {
    const nodes = await fetchSubscription(url, 15000, signal)
    log.info(`[resolveUrl] fetched ${nodes.length} nodes: ${nodes.map(n => `${n.name}(${n.type}, usable=${n.usable})`).join(', ')}`)
    if (!nodes.length) return { resolved: '', isSubscription: true, error: 'No nodes found in subscription' }

    // Only use nodes marked as usable (socks5/http/https)
    const usableNodes = nodes.filter(n => n.usable && n.url)
    if (!usableNodes.length) {
      const types = [...new Set(nodes.map(n => n.type))].join(', ')
      return { resolved: '', isSubscription: true, error: `No SOCKS5/HTTP nodes in subscription (found: ${types})` }
    }

    const node = usableNodes[0]
    const resolved = node.url

    const detected = detectRegion(node.name)
    log.info(`[resolveUrl] detected region: ${detected.region} (${detected.flag}) from "${node.name}"`)
    return { resolved, isSubscription: true, nodeName: node.name, nodeCount: nodes.length, detectedRegion: detected.region }
  } catch (err) {
    log.error(`[resolveUrl] error:`, err)
    return { resolved: '', isSubscription: true, error: (err as Error).message }
  }
}

const preferencePath = join(app.getPath('userData'), 'network-settings.enc')
let preferences: NetworkPreferences = { enabled: false, profile: null }
try {
  preferences = readNetworkPreferences(preferencePath)
  if (preferences.enabled && preferences.profile) preferences.lastGood ??= preferences.profile
} catch (error) {
  log.warn('Unable to load local network settings', error)
}

function remember(value: NetworkPreferences): void {
  saveNetworkPreferences(preferencePath, value)
  preferences = value
}

let tunnelTouched = false

async function connectProfile(profile: NetworkProfile, signal: AbortSignal, progress: (stage: NetworkStage) => void) {
  await startupCleanup
  signal.throwIfAborted()
  const resolved = await resolveProxyUrl(profile.proxyUrl, signal)
  if (resolved.error || !resolved.resolved) throw new Error(resolved.error || 'No proxy endpoint')
  const region = resolved.detectedRegion && resolved.detectedRegion !== 'auto' ? resolved.detectedRegion : profile.region
  signal.throwIfAborted()
  if (MOCK_MODE) return { region, endpoint: resolved.resolved, exitIp: profile.exitIp }
  const tunnel = await prepareTunnel(resolved.resolved, profile.tunnelUrl, signal)
  await singBoxManager.ensureInstalled((step, pct) => safeSend('tun:installProgress', { step, pct }), signal)
  signal.throwIfAborted()
  progress('switching')
  tunnelTouched = true
  if ((await singBoxManager.getInfoFresh()).tunRunning) await singBoxManager.stop(false)
  signal.throwIfAborted()
  const endpoint = await startTunInternal(resolved.resolved, tunnel, profile.useHelper, signal)
  progress('verifying')
  let lastError = 'Connectivity test failed'
  for (const delay of [500, 2000, 4000]) {
    await delayFor(delay, undefined, { signal })
    signal.throwIfAborted()
    const test = await singBoxManager.testConnectivity(profile.exitIp || undefined, false, signal)
    if (test.success) return { region, endpoint, exitIp: test.actualIp || profile.exitIp }
    lastError = test.error || lastError
    if (delay === 4000 && !(profile.exitIp && test.actualIp && test.actualIp !== profile.exitIp)
      && singBoxManager.recentOutboundActivity(30000).successes >= 3) {
      return { region, endpoint, exitIp: profile.exitIp }
    }
  }
  throw new Error(lastError)
}

// Never perform a public lookup in the desktop test harness.
const monitor = new NetworkMonitor((signal, details, shellReady) => detectNetwork(signal, details,
  MOCK_MODE ? async path => JSON.parse(process.env.INKESS_MOCK_EXITS || '{}')[path] : undefined, shellReady,
), publishNetwork)

let browserEnvironment = 0
const network = new NetworkController({
  connect: connectProfile,
  stop: async () => {
    if (!MOCK_MODE && (tunnelTouched || singBoxManager.getInfo().tunRunning)) {
      await singBoxManager.stop()
      tunnelTouched = false
    }
  },
  changed: state => {
    if (state.version !== browserEnvironment) {
      closeAllBrowserWindows()
      browserEnvironment = state.version
    }
    syncMonitor()
    publishNetwork()
  },
})

async function runNetworkAction(action: () => Promise<void>) {
  try {
    await action()
    return { success: true }
  } catch (error) {
    return { success: false, error: (error as Error).message }
  }
}

function syncMonitor() {
  const { enabled, phase } = network.state
  const available = !!mainWindow && _quitState === 'idle' && !enabled && !tunnelTouched &&
    (phase === 'off' || phase === 'error')
  monitor.configure(available, preferences.detection ?? defaultDetection)
}

function networkSnapshot() {
  return { ...network.state, detection: {
    settings: preferences.detection ?? defaultDetection, checking: monitor.checking,
    report: monitor.report, effective: shellEnvironment().effective,
  } }
}

function publishNetwork() {
  safeSend('network:changed', networkSnapshot())
}

ipcMain.handle('network:state', networkSnapshot)
ipcMain.handle('network:detection', (_event, input: DetectionSettings) => runNetworkAction(async () => {
  remember({ ...preferences, detection: validateDetection(input) })
  syncMonitor()
  publishNetwork()
}))
ipcMain.handle('network:refresh', (_event, details?: boolean) => monitor.refresh(details === true))
ipcMain.handle('network:profile', () => preferences.profile)
ipcMain.handle('network:lastGood', () => preferences.lastGood ?? (preferences.enabled ? preferences.profile : null))
ipcMain.handle('browser:hasWindows', () => getAllBrowserWindows().some(w => !w.isDestroyed()))
ipcMain.handle('network:cancel', () => runNetworkAction(async () => {
  await network.cancel()
  if (network.state.phase === 'off' && preferences.enabled) remember({ ...preferences, enabled: false })
}))
ipcMain.handle('network:save', (_event, input: NetworkProfile) => runNetworkAction(async () => {
  if (network.state.phase !== 'off') throw new Error('Stop the network before saving an inactive profile')
  remember({ ...preferences, enabled: false, profile: validateNetworkProfile(input) })
}))
ipcMain.handle('network:enable', (_event, input: NetworkProfile) => runNetworkAction(async () => {
  if (['connecting', 'stopping'].includes(network.state.phase)) throw new Error('Network is busy')
  const wasEnabled = network.state.enabled
  const profile = validateNetworkProfile(input)
  singBoxManager.clearAuthDenyCooldown()
  await network.connect(profile, true, () => remember({ ...preferences, enabled: true, profile, lastGood: profile }))
  if (network.state.phase !== 'on') return
  if (!wasEnabled && !MOCK_MODE) {
    void openBrowserWindow('https://browserleaks.com/ip', getBrowserConfig(), true)
      .catch(err => log.warn('IP check page:', err.message))
  }
}))
ipcMain.handle('tun:stop', () => runNetworkAction(async () => {
  try {
    remember({ ...preferences, enabled: false })
  } finally {
    await network.stop()
  }
}))
ipcMain.handle('tun:reconnect', (_event, manual?: boolean) => runNetworkAction(async () => {
  const { enabled, profile } = preferences
  const retry = manual === true && network.state.phase === 'error'
  if (!profile || (!enabled && !retry) || network.state.phase === 'stopping') throw new Error('Network is disabled')
  if (manual === true) singBoxManager.clearAuthDenyCooldown()
  await network.connect(profile, false, retry ? () => remember({ ...preferences, enabled: true, profile, lastGood: profile }) : undefined)
}))

function shellEnvironment() {
  const language = process.env.LANG || app.getSystemLocale().replace(/-/g, '_') + '.UTF-8'
  return resolveEnvironment(network.state, {
    TZ: process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone,
    LANG: language,
    LC_ALL: process.env.LC_ALL || '',
    LC_CTYPE: process.env.LC_CTYPE || language,
  }, monitor.report, preferences.detection)
}

ipcMain.handle('pty:cwd', async (_event, id: string) => {
  const cwd = await ptyManager.currentDirectory(id)
  return cwd && await isValidDirectory(cwd) ? cwd : null
})

// IPC: PTY — supports launching claude directly
ipcMain.handle('pty:create', async (_event, options: {
  cwd: string
  env?: Record<string, string>
  launchClaude?: boolean
}) => {
  try {
    log.info(`[pty:create] cwd=${options.cwd} launchClaude=${options.launchClaude}`)
    // Validate cwd exists and is a directory
    if (!await isValidDirectory(options.cwd)) {
      log.error(`[pty:create] invalid cwd: ${options.cwd}`)
      return { error: `Directory does not exist: ${options.cwd}` }
    }

    await monitor.beforeLaunch()
    if (_quitState !== 'idle' || _event.sender.isDestroyed()) return { error: 'Workspace closed' }

    let command: string | undefined
    let args: string[] = []

    if (options.launchClaude && cliManager.isInstalled()) {
      command = cliManager.getBinaryPath()
    }

    // --- Build clean PTY environment from scratch (whitelist approach) ---
    const toolsEnv = toolsManager.getEnvPatch()
    const claudeConfigDir = join(app.getPath('userData'), 'claude-config')
    const codexConfigDir = join(app.getPath('userData'), 'codex-config')
    mkdirSync(claudeConfigDir, { recursive: true })
    mkdirSync(codexConfigDir, { recursive: true })

    // Snapshot the committed region and generation in the same synchronous PTY creation.
    const { values: regionOverrides, effective } = shellEnvironment()

    // Browser interceptor env (BROWSER, INKESS_BROWSER_SOCK, ZDOTDIR)
    const interceptorEnv = browserInterceptor.getEnv()
    const binDir = browserInterceptor.getBinDir()
    const existingPath = toolsEnv.PATH || buildBasePath()
    // PATH for `claude` and `codex` commands inside the terminal: each engine's
    // active version lives at {userData}/cli/{engine}/{ver}/{binary}. The CLI
    // dir itself contains the binary directly (no bin/ subdir), so we add the
    // version dir of whichever version is active.
    const engineBinDirs: string[] = []
    for (const mgr of [cliManager, codexManager]) {
      const info = mgr.getInfo()
      if (info.installed && info.path) {
        const dir = info.path.substring(0, Math.max(info.path.lastIndexOf('/'), info.path.lastIndexOf('\\')))
        if (dir) engineBinDirs.push(dir)
      }
    }
    const cliPathPrefix = engineBinDirs.length > 0 ? engineBinDirs.join(delimiter) + delimiter : ''

    // Encode region vars for zdotdir .zshrc to re-apply after user's .zshrc
    const regionEnvStr = Object.entries({ ...DEFAULT_REGION_ENV, ...regionOverrides })
      .filter(([k]) => ['TZ', 'LANG', 'LC_ALL', 'LC_CTYPE'].includes(k))
      .map(([k, v]) => `${k}=${v}`).join('|')

    // Filter dangerous env vars from renderer-supplied options.env
    const BLOCKED_ENV_KEYS = new Set([
      'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
      'GIT_PROXY_COMMAND', 'GIT_SSH_COMMAND', 'NODE_OPTIONS',
      'ELECTRON_RUN_AS_NODE', 'ZDOTDIR', 'SHELL', 'HOME',
      'PATH', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
    ])
    const safeEnv: Record<string, string> = {}
    if (options.env) {
      for (const [k, v] of Object.entries(options.env)) {
        if (!BLOCKED_ENV_KEYS.has(k) && typeof v === 'string') safeEnv[k] = v
      }
    }

    // Build from scratch: clean base + region + tools + interceptor + caller
    const ptyEnv = buildCleanEnv(regionOverrides, {
      ...toolsEnv,
      ...interceptorEnv,
      ...safeEnv,
      CLAUDE_CONFIG_DIR: claudeConfigDir,
      CODEX_HOME: codexConfigDir,
      __INKESS_CLAUDE_CONFIG_DIR: claudeConfigDir,
      __INKESS_CODEX_HOME: codexConfigDir,
      __INKESS_REGION_ENV: regionEnvStr,
      // Engine bin dirs the ZDOTDIR .zshrc re-prepends after path_helper. Use
      // the platform PATH delimiter (':' on POSIX) — the .zshrc only runs on macOS.
      __INKESS_ENGINE_BIN_DIRS: engineBinDirs.join(delimiter),
      PATH: `${binDir}${delimiter}${cliPathPrefix}${existingPath}`,
    })

    const id = ptyManager.create(options.cwd, ptyEnv, command, args)
    const channel = new OutputChannel(
      (token, data) => safeSend('pty:data:' + id, { token, data }),
      () => ptyManager.setPaused(id, true),
      () => ptyManager.setPaused(id, false),
    )
    const metadata = { environmentVersion: network.state.version, region: effective.region,
      environmentKey: effective.key, timeZone: effective.timeZone }
    const terminal = { exitCode: undefined as number | undefined, channel, cwd: options.cwd, ...metadata, exited: false }
    terminalSessions.set(id, terminal)
    ptyMonitor.watch(id)
    const title = options.cwd.replace(/\\/g, '/').split('/').pop() || 'terminal'
    sessionRecorder.startSession(id, options.cwd, title)
    statsCollector.sessionStart(id, options.cwd)
    statsCollector.logEvent('tab:create', options.cwd)
    ptyManager.onData(id, (data) => {
      channel.push(data)
      ptyMonitor.feed(id, data)
      sessionRecorder.recordData(id, data)
    })
    ptyManager.onExit(id, (exitCode) => {
      terminal.exited = true
      terminal.exitCode = exitCode
      channel.flush()
      safeSend('pty:exit', { id, exitCode })
      ptyMonitor.unwatch(id)
      updateSleepBlocker()
      sessionRecorder.closeSession(id)
    })
    analytics.track('tab_create')
    return { id, ...metadata }
  } catch (err) {
    log.error('pty:create failed:', err)
    return { error: (err as Error).message }
  }
})

ipcMain.handle('pty:sessions', () => Array.from(terminalSessions, ([id, { cwd, environmentVersion, region, timeZone, environmentKey, exited }]) => ({
  id, cwd, environmentVersion, region, timeZone, environmentKey, exited,
})))
ipcMain.on('pty:attach', (_event, id, token) => {
  const terminal = terminalSessions.get(id)
  if (!terminal || typeof token !== 'string') return
  terminal.channel.attach(token)
  if (terminal.exited) safeSend('pty:exit', { id, exitCode: terminal.exitCode })
})
ipcMain.on('pty:detach', (_event, id, token) => terminalSessions.get(id)?.channel.detach(token))
ipcMain.on('pty:consumed', (_event, id, token, count) => terminalSessions.get(id)?.channel.acknowledge(token, count))

ipcMain.on('pty:write', (_event, payload) => {
  if (!payload || typeof payload.id !== 'string' || typeof payload.data !== 'string') return
  ptyManager.write(payload.id, payload.data)
  // sessionRecorder.recordInput removed: do not record keystrokes for security
})

ipcMain.on('pty:resize', (_event, payload) => {
  if (!payload || typeof payload.id !== 'string') return
  ptyManager.resize(payload.id, payload.cols, payload.rows)
})

ipcMain.on('pty:kill', (_event, payload: unknown) => {
  const { id } = (payload || {}) as { id?: string }
  if (typeof id !== 'string') return
  ptyManager.kill(id)
  terminalSessions.get(id)?.channel.detach()
  terminalSessions.delete(id)
  statsCollector.sessionClose(id)
  statsCollector.logEvent('tab:close', id)
  analytics.track('tab_close')
})

ipcMain.handle('pty:killAll', () => {
  closeAllTerminals()
})

function closeAllTerminals() {
  ptyManager.killAll()
  for (const { channel } of terminalSessions.values()) channel.detach()
  terminalSessions.clear()
}

// IPC: Shell actions
ipcMain.handle('shell:openExternal', (_event, url: string) => {
  if (!/^https?:\/\//i.test(url)) {
    log.warn(`Blocked openExternal with non-http URL: ${url}`)
    return
  }
  return shell.openExternal(url)
})

ipcMain.handle('shell:openPath', (_event, path: string) => {
  const normalized = normalize(resolve(path))
  const home = os.homedir()
  const homePrefixed = home + sep
  if (!normalized.startsWith(homePrefixed) && normalized !== home) {
    log.warn(`Blocked openPath outside home: ${normalized}`)
    return
  }
  return shell.openPath(normalized)
})

ipcMain.handle('shell:showItemInFolder', (_event, path: string) => {
  const normalized = normalize(resolve(path))
  const home = os.homedir()
  const homePrefixed = home + sep
  if (!normalized.startsWith(homePrefixed) && normalized !== home) {
    log.warn(`Blocked showItemInFolder outside home: ${normalized}`)
    return
  }
  shell.showItemInFolder(normalized)
})

ipcMain.handle('shell:selectDirectory', async () => {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory']
  })
  return result.canceled ? null : result.filePaths[0]
})

// IPC: Stats
ipcMain.handle('stats:getSummary', () => statsCollector.getSummary())
ipcMain.handle('stats:getEvents', () => statsCollector.getEvents())
ipcMain.handle('stats:getSessions', () => statsCollector.getSessions())
ipcMain.handle('stats:getLatency', () => statsCollector.getLatency())
ipcMain.handle('stats:getSystemLog', () => statsCollector.getSystemLog())
ipcMain.handle('stats:getStorageSize', () => statsCollector.getStorageSize())
ipcMain.handle('stats:clear', () => { statsCollector.clearAll(); return { success: true } })

// IPC: Session history
ipcMain.handle('session:list', () => sessionRecorder.listSessions())
ipcMain.handle('session:page', (_event, id: string, offset: number, end?: number) => sessionRecorder.readPage(id, offset, end))
ipcMain.handle('session:delete', (_event, id: string) => sessionRecorder.deleteSession(id))
ipcMain.handle('session:search', (_event, query: string) => sessionRecorder.searchSessions(query))
ipcMain.handle('session:clearAll', () => sessionRecorder.clearAll())

// IPC: Filesystem helpers (for drag & drop, file preview)
ipcMain.handle('fs:isDirectory', (_event, path: string) => {
  if (typeof path !== 'string') return false
  const resolved = resolve(normalize(path))
  const home = os.homedir()
  if (!resolved.startsWith(home + sep) && resolved !== home) return false
  return isValidDirectory(path)
})

ipcMain.handle('fs:exists', async (_event, path: string) => {
  if (typeof path !== 'string') return false
  try {
    const resolved = resolve(normalize(path))
    const home = os.homedir()
    if (!resolved.startsWith(home + sep) && resolved !== home) return false
    await access(resolved)
    return true
  } catch { return false }
})

let previewRequest: { id: string; abort: AbortController } | undefined
ipcMain.handle('fs:preview', async (_event, path: string, id: string, offset?: number) => {
  previewRequest?.abort.abort()
  const request = { id, abort: new AbortController() }
  previewRequest = request
  try { return await readPreview(path, request.abort.signal, offset) }
  finally { if (previewRequest === request) previewRequest = undefined }
})
ipcMain.on('fs:cancelPreview', (_event, id: string) => {
  if (previewRequest?.id === id) previewRequest.abort.abort()
})
ipcMain.handle('fs:directoryPage', (_event, id: string, path?: string) => directoryPage(id, path))
ipcMain.on('fs:closeDirectory', (_event, id: string) => closeDirectory(id))

// IPC: Renderer error reporting
ipcMain.on('log:error', (_event, { message, stack }: { message: string; stack?: string }) => {
  log.error(`[Renderer] ${message}`, stack || '')
  errorReporter.report(message, stack, 'renderer')
})

// IPC: Log upload
ipcMain.handle('logs:uploadFile', () => errorReporter.uploadLogFile())

// IPC: App auto-update
ipcMain.handle('appUpdate:check', () => checkForAppUpdate())
ipcMain.handle('appUpdate:download', () => downloadAppUpdate())
ipcMain.handle('appUpdate:install', () => installAppUpdate())

// IPC: Clipboard
ipcMain.handle('clipboard:writeText', (_event, text: string) => {
  clipboard.writeText(text)
})

ipcMain.handle('clipboard:saveImage', async (_event, buffer: ArrayBuffer) => {
  const MAX_IMAGE_SIZE = 50 * 1024 * 1024 // 50MB
  if (buffer.byteLength > MAX_IMAGE_SIZE) {
    throw new Error('Image too large (max 50MB)')
  }
  const tmpDir = join(app.getPath('userData'), 'tmp')
  mkdirSync(tmpDir, { recursive: true })
  const now = new Date()
  const ts = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}-${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`
  const filename = `paste-${ts}.png`
  const filepath = join(tmpDir, filename)
  await writeFile(filepath, Buffer.from(buffer))
  return filepath
})

ipcMain.handle('clipboard:getImageSize', async (_event, filepath: string) => {
  try {
    const expectedDir = join(app.getPath('userData'), 'tmp')
    const resolved = resolve(normalize(filepath))
    if (!resolved.startsWith(expectedDir + sep)) {
      return { size: 0 }
    }
    return { size: (await stat(resolved)).size }
  } catch {
    return { size: 0 }
  }
})

/** Generate auto-fill script for Claude login pages (max 10 retries) */
// IPC: Built-in browser (uses proxy + region env + address bar)

function getBrowserConfig() {
  return {
    region: network.state.region,
    regionEnv: REGION_ENV[network.state.region] || {},
    proxyEnabled: network.state.enabled,
    tunRunning: MOCK_MODE || singBoxManager.getInfo().tunRunning,
  }
}

async function openBuiltinBrowser(url: string): Promise<{ success?: boolean; error?: string }> {
  return openBrowserWindow(url, getBrowserConfig())
}

ipcMain.handle('browser:closeAll', () => {
  closeAllBrowserWindows()
})

ipcMain.handle('browser:open', async (_event, url: string) => {
  return openBuiltinBrowser(url)
})

ipcMain.handle('browser:openEmpty', async () => {
  return openBrowserEmpty(getBrowserConfig())
})

// IPC: Window controls (Windows only)
ipcMain.on('window:minimize', () => mainWindow?.minimize())
ipcMain.on('window:maximize', () => {
  if (mainWindow?.isMaximized()) mainWindow.unmaximize()
  else mainWindow?.maximize()
})
ipcMain.on('window:close', () => mainWindow?.close())

// IPC: App version
ipcMain.handle('app:getVersion', () => {
  return app.getVersion()
})

// IPC: Analytics (renderer → main)
ipcMain.on('analytics:track', (_event, { event, props }: { event: string; props?: Record<string, unknown> }) => {
  analytics.track(event, props)
})

// --- Window focus tracking ---
let isWindowFocused = true

// --- Sleep inhibitor ---
let sleepBlockerId: number | null = null
let sleepInhibitorEnabled = true

// --- PTY Monitor: broadcast activity events + notifications + sleep ---
ptyMonitor.on('activity', (event: PtyActivityEvent) => {
  safeSend('pty:activity', event)

  if (event.type === 'ttfb-ready') {
    statsCollector.sessionRecordTtfb(event.id, parseInt(event.payload ?? '0'))
  } else if (event.type === 'token-usage') {
    try {
      const parsed = JSON.parse(event.payload ?? '{}')
      statsCollector.sessionSetTokens(event.id, {
        inputTokens: typeof parsed.input === 'number' ? parsed.input : undefined,
        outputTokens: typeof parsed.output === 'number' ? parsed.output : undefined,
        totalTokens: typeof parsed.total === 'number' ? parsed.total : undefined,
        cost: typeof parsed.cost === 'number' ? `$${parsed.cost}` : undefined,
      })
    } catch { /* ignore malformed payload */ }
  }

  // Auto-open detected URLs in built-in browser (works on all platforms,
  // especially needed on Windows where `start` cmd builtin can't be intercepted)
  if (event.type === 'url-open' && event.payload) {
    openBuiltinBrowser(event.payload).catch(err =>
      log.error('[PtyMonitor] failed to open URL:', err)
    )
  }

  if (event.type === 'task-complete' && !isWindowFocused) {
    safeSend('notification:shouldShow', event)
  }

  updateSleepBlocker()
})

function updateSleepBlocker() {
  const active = sleepInhibitorEnabled && ptyMonitor.isAnyStreaming()
  if (active && sleepBlockerId === null) {
    sleepBlockerId = powerSaveBlocker.start('prevent-app-suspension')
    safeSend('power:sleepInhibitChange', true)
  } else if (!active && sleepBlockerId !== null) {
    powerSaveBlocker.stop(sleepBlockerId)
    sleepBlockerId = null
    safeSend('power:sleepInhibitChange', false)
  }
}

ipcMain.handle('notification:show', (_event, { title, body }: { title: string; body: string }) => {
  if (Notification.isSupported()) {
    new Notification({ title, body, silent: false }).show()
  }
})

ipcMain.handle('app:isFocused', () => isWindowFocused)

ipcMain.on('power:setSleepInhibitorEnabled', (_event, enabled: boolean) => {
  sleepInhibitorEnabled = enabled
  updateSleepBlocker()
})

// IPC: Git branch
const branchLookups = new Map<string, Promise<string | null>>()
ipcMain.handle('git:getBranch', (_event, cwd: string) => {
  if (typeof cwd !== 'string' || !cwd) return null
  const existing = branchLookups.get(cwd)
  if (existing) return existing
  const task = promisify(execFile)('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd, timeout: 3000, windowsHide: true, env: { ...process.env, ...toolsManager.getEnvPatch() },
  }).then(({ stdout }) => stdout.trim() || null).catch(() => null).finally(() => branchLookups.delete(cwd))
  branchLookups.set(cwd, task)
  return task
})

/**
 * Initialize chat mode subsystem. Isolated from CLI initialization so that
 * a chat-mode failure cannot break the CLI experience.
 */
async function initChatMode(): Promise<void> {
  try {
    const claudeConfigDir = join(app.getPath('userData'), 'claude-config')
    const codexConfigDir = join(app.getPath('userData'), 'codex-config')
    mkdirSync(claudeConfigDir, { recursive: true })
    mkdirSync(codexConfigDir, { recursive: true })

    // Pre-create empty MCP config so buildArgs() never touches electron require()
    const { initEmptyMcpConfig } = await import('./chat/sandbox')
    initEmptyMcpConfig(app.getPath('userData'))

    await chatStore.init()
    // Patch cliVersion so newly-created chats record which CLI they started with
    ;(chatStore as unknown as { cliVersion: string }).cliVersion =
      cliManager.getInfo().version || 'unknown'

    chatManager = new ChatManager({
      store: chatStore,
      getCliBinaryPath: (engine) => {
        const mgr = engine === 'codex' ? codexManager : cliManager
        const info = mgr.getInfo()
        return info.installed ? info.path : ''
      },
      regionEnv: () => shellEnvironment().values,
      extraEnv: () => {
        // PATH parity with PTY mode: tools env + Homebrew/.local/bin/etc. via
        // buildBasePath, plus the active engine bin dirs prepended so codex/claude
        // can shell out to git/node/etc. on Dock-launched apps where
        // process.env.PATH is just /usr/bin:/bin.
        const toolsPatch = toolsManager.getEnvPatch()
        const enginePathSegs: string[] = []
        for (const mgr of [cliManager, codexManager]) {
          const info = mgr.getInfo()
          if (info.installed && info.path) {
            const idx = Math.max(info.path.lastIndexOf('/'), info.path.lastIndexOf('\\'))
            if (idx > 0) enginePathSegs.push(info.path.substring(0, idx))
          }
        }
        const basePath = toolsPatch.PATH || buildBasePath()
        const chatPath = enginePathSegs.length > 0
          ? enginePathSegs.join(delimiter) + delimiter + basePath
          : basePath
        return {
          CLAUDE_CONFIG_DIR: claudeConfigDir,
          CODEX_HOME: codexConfigDir,
          ...toolsPatch,
          PATH: chatPath,
        }
      },
      onEvent: (p) => safeSend('chat:stream', p),
      onEnd: (p) => safeSend('chat:end', p),
    })

    registerChatIPC({
      mainWindow: () => mainWindow,
      beforeLaunch: async () => {
        await monitor.beforeLaunch()
        if (_quitState !== 'idle' || !mainWindow) throw new Error('Workspace closed')
      },
      store: chatStore,
      manager: chatManager,
      claudeConfigDir,
    })
  } catch (err) {
    log.error('[chat] init failed:', err)
  }
}

// App lifecycle
app.on('child-process-gone', (_event, details) => {
  if (details.reason !== 'clean-exit') log.warn('Electron child exited', details.type, details.reason, details.exitCode)
})
app.whenReady().then(async () => {
  // CSP — apply in both dev and production
  // Dev mode is slightly looser (allows localhost connections for HMR)
  const isDev = !!process.env.ELECTRON_RENDERER_URL
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    // Dev mode needs 'unsafe-inline' + 'unsafe-eval' for Vite HMR/React preamble
    const scriptSrc = isDev ? "script-src 'self' 'unsafe-inline' 'unsafe-eval'" : "script-src 'self'"
    const connectSrc = isDev
      ? "connect-src 'self' ws://localhost:* http://localhost:* https://llm.inkessai.com https://download.inkessai.com https://inkess-app.oss-ap-northeast-1.aliyuncs.com"
      : "connect-src https://llm.inkessai.com https://download.inkessai.com https://inkess-app.oss-ap-northeast-1.aliyuncs.com"
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [
          `default-src 'self'; ${scriptSrc}; style-src 'self' 'unsafe-inline'; ` +
          `${connectSrc}; font-src 'self'; img-src 'self' data: blob:;`
        ]
      }
    })
  })

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'clipboard-read' || permission === 'clipboard-sanitized-write') {
      callback(true)
    } else {
      callback(false)
    }
  })

  // Clean up expired temp files (older than 7 days)
  try {
    const tmpDir = join(app.getPath('userData'), 'tmp')
    if (existsSync(tmpDir)) {
      const { readdirSync, unlinkSync: rmFile, statSync: fstat } = require('fs') as typeof import('fs')
      const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
      for (const f of readdirSync(tmpDir)) {
        const fp = join(tmpDir, f)
        try { if (fstat(fp).mtimeMs < cutoff) rmFile(fp) } catch { /* ignore */ }
      }
    }
  } catch { /* ignore */ }

  // Start browser interceptor — redirects PTY `open` / BROWSER calls to built-in browser
  browserInterceptor.start((url) => {
    openBuiltinBrowser(url).catch(err => log.error('[BrowserInterceptor] failed to open URL:', err))
  })

  // --- Chat mode wiring (spec §3) -----------------------------------------
  await initChatMode()

  powerMonitor.on('resume', () => monitor.networkChanged())
  createWindow()
  setupMenu()
  if (preferences.enabled && preferences.profile) {
    void network.connect(preferences.profile).catch(err => log.warn('Network restore:', err.message))
  } else {
    syncMonitor()
  }

  analytics.track('app_launch', {
    claude_installed: cliManager.isInstalled() ? 'yes' : 'no',
    codex_installed: codexManager.isInstalled() ? 'yes' : 'no',
    cli_version: cliManager.isInstalled() ? 'installed' : 'not_installed', // legacy field
  })

  onUpdateStatus((status) => {
    safeSend('appUpdate:status', status)
  })

  // Delay update check until TUN is likely ready (60s instead of 5s).
  // On macOS, skip automatic main-process network checks by default because
  // Electron/Node TLS callbacks have reproduced native crashes after TUN starts.
  if (process.platform === 'darwin' && process.env.INKESS_ENABLE_MAC_BACKGROUND_NET !== '1') {
    log.info('[startup] automatic update check skipped on macOS')
  } else {
    setTimeout(() => checkForAppUpdate(), 60000)
  }
  statsCollector.logEvent('app:launch', app.getVersion())

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
      syncMonitor()
    }
  })
})

// ─── App quit flow ─────────────────────────────────────────
//
// State machine for graceful shutdown. Prior implementation had a double-quit
// race: first Cmd+Q fires before-quit → preventDefault → starts async work.
// If the user impatiently Cmd+Q's again while the work is still running, the
// second before-quit sees `_quitting=true`, RETURNS WITHOUT preventDefault,
// and Electron proceeds with the default quit → windows close → process
// exits → the first handler's .then never reaches singBoxManager.stop().
//
// Fix: three-state flag. `running` (work in progress) → second call MUST
// preventDefault again and wait; `done` (work complete, awaiting app.quit) →
// second call allows Electron's default quit to run.
//
// All diagnostic events are logged synchronously so they survive even if
// the process is force-killed mid-shutdown.
let _quitState: 'idle' | 'running' | 'done' = 'idle'

// Upper bound on shutdown work. Anything longer than this and we force
// quit anyway — no user should be stuck with an unquittable app because of
// a misbehaving sudo prompt or hung sing-box. 30s is generous for the
// worst-case path (osascript sudo restore DNS + SIGTERM wait + SIGKILL wait).
const QUIT_WORK_HARD_TIMEOUT_MS = 30000

async function doQuitWork(): Promise<void> {
  log.info('[before-quit] doQuitWork start')

  // Chat cleanup — synchronous enough to run first (just kills children,
  // waits <3s for SIGKILL grace). Removes IPC handlers so a second Cmd+Q
  // doesn't trigger stale paths.
  const chatsClosed = chatManager?.cancelAll()
  try {
    unregisterChatIPC()
    log.info('[before-quit] chat cleanup complete')
  } catch (err) {
    log.warn('[before-quit] chat cleanup failed:', err)
  }

  closeAllTerminals()
  const work = Promise.all([chatsClosed, sessionRecorder.drain(), (async () => {
    try {
      singBoxManager.closeHelperSubscription()
      if (network.state.phase !== 'off' || singBoxManager.getInfo().tunRunning) await network.stop()
      log.info('[before-quit] singBoxManager.stop() returned')
    } catch (err) {
      log.error('[before-quit] Failed to stop tunnel:', err)
    }
  })()])

  let timeout: NodeJS.Timeout | undefined
  const hardTimeout = new Promise<void>((resolve) => {
    timeout = setTimeout(() => {
      log.error(`[before-quit] doQuitWork hard timeout (${QUIT_WORK_HARD_TIMEOUT_MS}ms) — aborting`)
      resolve()
    }, QUIT_WORK_HARD_TIMEOUT_MS)
  })

  try {
    await Promise.race([work, hardTimeout])
  } finally {
    clearTimeout(timeout)
  }
  log.info('[before-quit] doQuitWork finished')
}

app.on('before-quit', (event) => {
  log.info(`[before-quit] fired, state=${_quitState}`)
  if (_quitState === 'done') {
    // Second call after doQuitWork completed — from our own app.quit()
    // below. Let Electron proceed with the default quit flow.
    log.info('[before-quit] state=done — allowing Electron to quit')
    return
  }
  // Any other state (idle or running) → block the default quit. Running
  // state means user double-Cmd+Q'd while our async work is still in
  // flight; we must NOT let Electron force-exit before stop() completes.
  event.preventDefault()

  if (_quitState === 'running') {
    log.info('[before-quit] state=running — ignoring duplicate, waiting for first invocation')
    return
  }

  _quitState = 'running'
  monitor.stop()
  doQuitWork()
    .catch((err) => log.error('[before-quit] doQuitWork rejected:', err))
    .finally(() => {
      _quitState = 'done'
      log.info('[before-quit] transitioning to done — calling app.quit()')
      setTimeout(() => {
        if (BrowserWindow.getAllWindows().length === 0) {
          log.warn('Quit cleanup finished and all windows closed; ending remaining event loop')
          app.exit(0)
        }
      }, 5000).unref()
      app.quit()
    })
})

app.on('will-quit', () => {
  // Last-chance diagnostic. Fires after all before-quit listeners have
  // settled and Electron is about to tear down. If we reach here without
  // `[before-quit] doQuitWork finished` in the log, the quit work was
  // interrupted (external SIGKILL or similar).
  log.info(`[will-quit] fired, state=${_quitState}`)
})

// Handle process signals for cleanup
for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => {
    log.info(`[${sig}] received — cleaning up tunnel`)
    app.quit()
  })
}

app.on('window-all-closed', async () => {
  log.info('[window-all-closed] fired')
  closeDirectories()
  // Close all browser windows
  closeAllBrowserWindows()
  browserInterceptor.stop()
  statsCollector.logEvent('app:quit')
  statsCollector.dispose()
  closeAllTerminals()
  analytics.flushSync()
  errorReporter.flushSync()
  if (sleepBlockerId !== null) {
    powerSaveBlocker.stop(sleepBlockerId)
    sleepBlockerId = null
  }
  if (process.platform !== 'darwin') {
    // before-quit handler will stop sing-box
    setTimeout(() => app.quit(), 500)
  }
})

function setupMenu(): void {
  const isMac = process.platform === 'darwin'
  const mod = isMac ? 'Cmd' : 'Ctrl'

  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' as const },
        { type: 'separator' as const },
        { role: 'hide' as const },
        { role: 'hideOthers' as const },
        { role: 'unhide' as const },
        { type: 'separator' as const },
        { role: 'quit' as const }
      ]
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'New Tab', accelerator: `${mod}+T`, click: () => safeSend('app:newTab') },
        { label: 'Close Tab', accelerator: `${mod}+W`, click: () => safeSend('app:closeTab') },
        { type: 'separator' },
        {
          label: 'Open Folder...', accelerator: `${mod}+O`,
          click: async () => {
            if (!mainWindow) return
            const result = await dialog.showOpenDialog(mainWindow, { properties: ['openDirectory'] })
            if (!result.canceled && result.filePaths[0]) {
              safeSend('app:openFolder', result.filePaths[0])
            }
          }
        },
        { type: 'separator' },
        ...(isMac ? [] : [{ role: 'quit' as const }])
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
        { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' }, { role: 'forceReload' }, { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    },
    {
      label: 'Tabs',
      submenu: Array.from({ length: 9 }, (_, i) => ({
        label: `Tab ${i + 1}`, accelerator: `${mod}+${i + 1}`,
        click: () => safeSend('app:switchTab', i)
      }))
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' as const }, { role: 'zoom' as const },
        ...(isMac ? [{ type: 'separator' as const }, { role: 'front' as const }] : [{ role: 'close' as const }])
      ]
    }
  ]

  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
