import { create } from 'zustand'
import { systemEnvironment, type NetworkEnvironment } from '../../shared/network'

interface NetworkState {
  environment: NetworkEnvironment
  applying: boolean
  setApplying: (applying: boolean) => void
  testing: boolean
  setEnvironment: (environment: NetworkEnvironment) => void
}

export const useNetworkStore = create<NetworkState>(set => ({
  environment: systemEnvironment,
  applying: false,
  setApplying: applying => set({ applying }),
  testing: false,
  setEnvironment: environment => set({ environment }),
}))

// Both the title bar and the network panel verify the active connection.
// Keep one request in flight even when the panel closes during the check.
export async function testConnection() {
  const { applying, testing, environment } = useNetworkStore.getState()
  const tunnel = environment.appProxy?.tunnel?.phase
  if (applying || testing || environment.phase !== 'on' || environment.stage ||
    tunnel === 'starting' || tunnel === 'stopping') return
  useNetworkStore.setState({ applying: true, testing: true })
  try {
    return await window.api.network.testConnectivity()
  } finally {
    useNetworkStore.setState({ applying: false, testing: false })
  }
}
