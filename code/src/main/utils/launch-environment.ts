import { mkdirSync } from 'fs'
import { join, dirname, delimiter } from 'path'
import { buildCleanEnv, buildBasePath, DEFAULT_REGION_ENV } from './clean-env'
import type { CliManager } from '../cli/cli-manager'
import type { ToolsManager } from '../tools/tools-manager'
import type { BrowserInterceptor } from '../browser/browser-interceptor'

export function createLaunchEnvironment(root: string, engines: CliManager[], tools: ToolsManager, browser: BrowserInterceptor) {
  const claudeConfigDir = join(root, 'claude-config')
  const codexConfigDir = join(root, 'codex-config')
  mkdirSync(claudeConfigDir, { recursive: true })
  mkdirSync(codexConfigDir, { recursive: true })

  function snapshot() {
    const patch = tools.getEnvPatch()
    const dirs = engines.map(engine => engine.getInfo()).filter(info => info.installed && info.path).map(info => dirname(info.path))
    const common = { ...patch, CLAUDE_CONFIG_DIR: claudeConfigDir, CODEX_HOME: codexConfigDir,
      PATH: [...dirs, patch.PATH || buildBasePath()].join(delimiter) }
    return { common, engineDirs: dirs.join(delimiter) }
  }

  function terminal(regionOverrides: Record<string, string>, supplied?: Record<string, string>) {
    const { common, engineDirs } = snapshot()
    // Encode region vars for zdotdir .zshrc to re-apply after user's .zshrc
    const regionEnvStr = Object.entries({ ...DEFAULT_REGION_ENV, ...regionOverrides })
      .filter(([k]) => ['TZ', 'LANG', 'LC_ALL', 'LC_CTYPE'].includes(k))
      .map(([k, v]) => `${k}=${v}`).join('|')

    // Filter dangerous env vars from renderer-supplied overrides
    const BLOCKED_ENV_KEYS = new Set([
      'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'DYLD_LIBRARY_PATH',
      'GIT_PROXY_COMMAND', 'GIT_SSH_COMMAND', 'NODE_OPTIONS',
      'ELECTRON_RUN_AS_NODE', 'ZDOTDIR', 'SHELL', 'HOME',
      'PATH', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
    ])
    const safeEnv: Record<string, string> = {}
    if (supplied) {
      for (const [k, v] of Object.entries(supplied)) {
        if (!BLOCKED_ENV_KEYS.has(k.toUpperCase()) && typeof v === 'string') safeEnv[k] = v
      }
    }

    // Build from scratch: clean base + region + tools + interceptor + caller
    return buildCleanEnv(regionOverrides, {
      ...common,
      ...browser.getEnv(),
      ...safeEnv,
      CLAUDE_CONFIG_DIR: claudeConfigDir,
      CODEX_HOME: codexConfigDir,
      __INKESS_CLAUDE_CONFIG_DIR: claudeConfigDir,
      __INKESS_CODEX_HOME: codexConfigDir,
      __INKESS_REGION_ENV: regionEnvStr,
      // Engine bin dirs the ZDOTDIR .zshrc re-prepends after path_helper. Use
      // the platform PATH delimiter (':' on POSIX) — the .zshrc only runs on macOS.
      __INKESS_ENGINE_BIN_DIRS: engineDirs,
      PATH: `${browser.getBinDir()}${delimiter}${common.PATH}`,
    })

  }
  return { terminal, base: () => snapshot().common, claudeConfigDir, codexConfigDir }
}
