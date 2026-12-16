// Debug WebView only. Sample at stable points, never during an IPC transition.
window.soakNetwork = async ({ profile, choice, ip, success, assert }) => {
  const { network, nodes, deviceTunnel } = window.api
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
  const sample = async phase => {
    await pause(150)
    document.title = 'TitoraTest:STEP sample ' + cycle + ' ' + phase
    await pause(450)
  }
  await success(network.save(profile), 'save')
  const end = performance.now() + window.testSoakSeconds * 1000
  let cycle = 0
  do {
    cycle++
    await success(nodes.resume(), 'resume')
    assert(await ip() === '198.51.100.1', 'persisted exit')
    await success(deviceTunnel(true), 'lease')
    await success(nodes.select(choice(1)), 'staged switch')
    if (cycle % 10 === 0) await pause(5500)
    assert((await network.state()).appProxy.tunnel.phase === 'on', 'lease survived')
    await sample('on')
    await success(deviceTunnel(false), 'release')
    assert(!(await nodes.select(choice(3))).success, '502 rejected')
    assert(await ip() === '198.51.100.2', 'verified rollback')
    await success(nodes.select(choice(0)), 'in-place switch')
    await success(network.testConnectivity(), 'check route')
    const job = crypto.randomUUID()
    const pending = nodes.import(job, { ...profile, proxyUrl: window.testSubscription + '/slow' }).catch(String)
    await pause(80)
    await nodes.cancel(job)
    assert(await pending === 'cancelled', 'cancel import')
    await success(network.stop(), 'stop')
    const state = await network.state()
    assert(state.phase === 'off' && state.appProxy.tunnel.phase === 'off', 'disconnected')
    await sample('off')
  } while (performance.now() < end)
}
