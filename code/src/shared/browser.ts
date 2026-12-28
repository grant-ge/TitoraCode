// IDs reference the encrypted network library. No upstream URL, secret or
// user-controlled filesystem path is part of a browser profile.
export interface BrowserProfile {
  id: string
  name: string
  network?: string
  node?: string
  region: string
}
