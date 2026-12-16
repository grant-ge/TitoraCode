import { create } from 'zustand'
import { systemEnvironment, type NetworkEnvironment } from '../../shared/network'

interface NetworkState {
  environment: NetworkEnvironment
  testing: boolean
  setEnvironment: (environment: NetworkEnvironment) => void
  setTesting: (testing: boolean) => void
}

export const useNetworkStore = create<NetworkState>(set => ({
  environment: systemEnvironment,
  testing: false,
  setEnvironment: environment => set({ environment }),
  setTesting: testing => set({ testing }),
}))
