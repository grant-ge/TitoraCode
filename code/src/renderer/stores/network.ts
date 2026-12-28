import { create } from 'zustand'
import { systemEnvironment, type NetworkEnvironment } from '../../shared/network'

interface NetworkState {
  environment: NetworkEnvironment
  applying: boolean
  setApplying: (applying: boolean) => void
  testing: boolean
  setEnvironment: (environment: NetworkEnvironment) => void
  setTesting: (testing: boolean) => void
}

export const useNetworkStore = create<NetworkState>(set => ({
  environment: systemEnvironment,
  applying: false,
  setApplying: applying => set({ applying }),
  testing: false,
  setEnvironment: environment => set({ environment }),
  setTesting: testing => set({ testing }),
}))
