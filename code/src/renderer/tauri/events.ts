import { listen } from '@tauri-apps/api/event'

// A React effect can unmount while Tauri is still registering the listener.
// Stop delivery immediately and release the native listener exactly once.
export function onEvent<T>(name: string, callback: (data: T) => void) {
  let active = true
  const registration = listen<T>(name, event => {
    if (active) callback(event.payload)
  }).catch(() => {
    if (active) console.error('Could not subscribe to', name)
  })

  return () => {
    if (!active) return
    active = false
    void registration.then(dispose => dispose?.()).catch(() => console.error('Could not unsubscribe from', name))
  }
}
