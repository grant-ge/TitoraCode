import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { app } from 'electron'

// Mock electron
vi.mock('electron', () => ({
  app: { get isPackaged() { return false }, getPath: () => '/tmp/test-userdata' },
}))

// Mock fs
const mockExistsSync = vi.fn((_path: string) => false)
const mockReadFileSync = vi.fn((_path: string) => '')
vi.mock('fs', () => ({
  existsSync: (path: string) => mockExistsSync(path),
  readFileSync: (path: string) => mockReadFileSync(path),
  mkdirSync: vi.fn(),
  chmodSync: vi.fn(),
  unlinkSync: vi.fn(),
  writeFileSync: vi.fn(),
  renameSync: vi.fn(),
  copyFileSync: vi.fn(),
  createWriteStream: vi.fn(() => ({ on: vi.fn() })),
}))

// Mock shared fetch utils
vi.mock('@main/utils/fetch', () => ({
  fetchWithTimeout: (...args: any[]) => mockFetch(...args),
  sha256File: vi.fn(async () => 'abc123'),
}))

// Mock child_process
const mockExecSync = vi.fn()
vi.mock('child_process', () => ({
  execSync: (...args: any[]) => mockExecSync(...args),
}))

// Mock stream/promises
vi.mock('stream/promises', () => ({
  pipeline: vi.fn(async () => {}),
}))

// Mock logger
vi.mock('@main/logger', () => ({
  default: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}))

// Mock fetch
const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

import { CliManager } from '@main/cli/cli-manager'

describe('CliManager', () => {
  let cli: CliManager

  beforeEach(() => {
    vi.clearAllMocks()
    cli = new CliManager()
  })

  describe('getInfo', () => {
    it('returns not installed when binary missing', () => {
      mockExistsSync.mockReturnValue(false)
      const info = cli.getInfo()
      expect(info.installed).toBe(false)
      expect(info.version).toBeNull()
    })

    it('returns installed with version from .active file', () => {
      // Versioned layout: .active file holds the current version string,
      // {cliDir}/{version}/claude is the binary.
      mockExistsSync.mockReturnValue(true)
      mockReadFileSync.mockReturnValue('1.0.5')
      const info = cli.getInfo()
      expect(info.installed).toBe(true)
      expect(info.version).toBe('1.0.5')
    })

    it('trims whitespace/newline from .active file', () => {
      mockExistsSync.mockReturnValue(true)
      mockReadFileSync.mockReturnValue('1.0.5\n')
      const info = cli.getInfo()
      expect(info.installed).toBe(true)
      expect(info.version).toBe('1.0.5')
    })
  })

  describe('packaged engines', () => {
    const previousResources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')

    beforeEach(() => {
      Object.defineProperty(process, 'resourcesPath', { configurable: true, value: '/bundle' })
      vi.spyOn(app, 'isPackaged', 'get').mockReturnValue(true)
    })

    afterEach(() => {
      vi.restoreAllMocks()
      if (previousResources) Object.defineProperty(process, 'resourcesPath', previousResources)
      else Reflect.deleteProperty(process, 'resourcesPath')
    })

    it('runs Codex from its native package layout on a clean install', async () => {
      const bin = 'vendor/aarch64-apple-darwin/bin/codex'
      mockReadFileSync.mockImplementation(path => path.endsWith('bundled.json')
        ? JSON.stringify({ version: '0.175.0', bin }) : '')
      mockExistsSync.mockImplementation(path => path === '/bundle/cli/codex/' + bin)
      mockFetch.mockRejectedValueOnce(new Error('offline'))

      const codex = new CliManager('codex')
      expect(codex.getBinaryPath()).toBe('/bundle/cli/codex/' + bin)
      expect(await codex.listVersions()).toEqual(['0.175.0'])
      await codex.installVersion('0.175.0')
      expect(mockFetch).toHaveBeenCalledTimes(1)
    })

    it('keeps a locally selected version active', () => {
      mockReadFileSync.mockImplementation(path => path.endsWith('.active') ? '1.0.5' : '')
      mockExistsSync.mockReturnValue(true)
      expect(cli.getBinaryPath()).toBe('/tmp/test-userdata/cli/claude/1.0.5/claude')
    })
  })

  describe('isInstalled', () => {
    it('returns false when binary missing', () => {
      mockExistsSync.mockReturnValue(false)
      expect(cli.isInstalled()).toBe(false)
    })

    it('returns true when binary exists', () => {
      mockExistsSync.mockReturnValue(true)
      expect(cli.isInstalled()).toBe(true)
    })
  })
})