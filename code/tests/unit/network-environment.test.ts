import { describe, expect, it, vi } from 'vitest'
import { NetworkController } from '../../src/main/proxy/network-controller'
import type { NetworkProfile } from '../../src/shared/network'

const japan: NetworkProfile = {
  region: 'jp', proxyUrl: 'socks5://example.test:1080', tunnelUrl: '', exitIp: '192.0.2.9', useHelper: true,
}
const route = { region: japan.region, endpoint: japan.proxyUrl, exitIp: japan.exitIp }

function fixture() {
  const ops = { connect: vi.fn(async () => route), stop: vi.fn(async () => {}), changed: vi.fn() }
  return { ops, network: new NetworkController(ops) }
}

describe('terminal network environments', () => {
  it('commits only after verification, preserves a generation across recovery and starts a new one after disabling', async () => {
    const { network } = fixture()
    const connecting = network.connect(japan)
    expect(network.state).toMatchObject({ phase: 'connecting', version: 0, region: 'auto' })
    await connecting
    expect(network.state).toMatchObject({ phase: 'on', version: 1, region: 'jp' })
    await network.connect(japan)
    expect(network.state.version).toBe(1)
    await network.stop()
    expect(network.state).toMatchObject({ phase: 'off', version: 2, region: 'auto' })
    await network.connect(japan)
    expect(network.state.version).toBe(3)
  })

  it('marks a terminal stale after an exit changes even in the same region', async () => {
    const { network, ops } = fixture()
    await network.connect(japan)
    ops.connect.mockResolvedValueOnce({ ...route, exitIp: '192.0.2.10' })
    await network.connect(japan)
    expect(network.state.version).toBe(2)
  })

  it('keeps system terminals current if activation fails', async () => {
    const { ops, network } = fixture()
    ops.connect.mockRejectedValueOnce(new Error('Exit mismatch'))
    await expect(network.connect(japan)).rejects.toThrow('Exit mismatch')
    expect(network.state).toMatchObject({ phase: 'error', version: 0, region: 'auto' })
    expect(ops.stop).toHaveBeenCalledOnce()
  })

  it('keeps the working route and saved settings if preparation fails or is cancelled', async () => {
    const { network, ops } = fixture()
    await network.connect(japan)
    const before = network.state
    const commit = vi.fn()
    const candidate = { ...japan, region: 'sg' }
    ops.connect.mockRejectedValueOnce(new Error('HTTP 503'))
    await expect(network.connect(candidate, true, commit)).rejects.toThrow('503')
    expect(network.state).toEqual(before)
    let finish!: (value: typeof route) => void
    ops.connect.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const switching = network.connect(candidate, true, commit)
    expect(network.state.stage).toBe('preparing')
    const cancelling = network.cancel()
    finish({ ...route, region: 'sg' })
    await Promise.all([switching, cancelling])
    expect(network.state).toEqual(before)
    expect(commit).not.toHaveBeenCalled()
    expect(ops.stop).not.toHaveBeenCalled()
  })

  it('cleans up a cancelled switch after the previous tunnel was torn down', async () => {
    const stop = vi.fn(async () => {})
    const network = new NetworkController({
      stop, changed: vi.fn(),
      async connect(profile, signal, progress) {
        if (profile.region === 'jp') return route
        progress('switching')
        progress('verifying')
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
      },
    })
    await network.connect(japan)
    const switching = network.connect({ ...japan, region: 'sg' }, true)
    expect(network.state.stage).toBe('verifying')
    await network.cancel()
    await switching
    expect(stop).toHaveBeenCalledOnce()
    expect(network.state).toMatchObject({ phase: 'off', enabled: false, version: 2 })
  })

  it('never publishes a new working route when saving it fails', async () => {
    const { network, ops } = fixture()
    await expect(network.connect(japan, true, () => { throw new Error('Disk full') })).rejects.toThrow('Disk full')
    expect(ops.stop).toHaveBeenCalledOnce()
    expect(network.state).toMatchObject({ phase: 'error', enabled: false })
    expect(ops.changed.mock.calls.flat()).not.toContainEqual(expect.objectContaining({ phase: 'on' }))
  })

  it('coalesces retries and prevents late verification from reactivating a stopped tunnel', async () => {
    const { ops, network } = fixture()
    let finish!: (value: typeof route) => void
    ops.connect.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const connecting = network.connect(japan)
    expect(network.connect(japan)).toBe(connecting)
    const stopping = network.stop()
    expect(network.stop()).toBe(stopping)
    await expect(network.connect(japan)).rejects.toThrow('stopping')
    finish(route)
    await Promise.all([connecting, stopping])
    expect(network.state).toMatchObject({ version: 0, phase: 'off' })
    expect(ops.stop).toHaveBeenCalledOnce()
  })
})
