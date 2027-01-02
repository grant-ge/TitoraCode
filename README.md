# TitoraCode

**English** · [简体中文](README.zh-CN.md)

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode is a local terminal workspace built with Tauri 2, Rust and React. Open projects, browse files, switch between terminals and revisit earlier sessions. Claude Code and Codex handle their own authentication. No workspace account is required.

## Download and install

| Platform | Stable installer | Installation |
| --- | --- | --- |
| macOS 13+ · Apple Silicon · 1.4.35 | [Download DMG](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.35/TitoraCode-stable-1.4.35-arm64.dmg) · [SHA-256](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.35/SHA256SUMS.txt) | [Signed and notarized release](https://github.com/grant-ge/TitoraCode/releases/tag/macos-v1.4.35) |
| Ubuntu / Debian · Intel or AMD 64-bit · 1.4.34 | [Download DEB](https://github.com/grant-ge/TitoraCode/releases/download/linux-v1.4.34/TitoraCode-1.4.34-linux-amd64.deb) · [SHA-256](https://github.com/grant-ge/TitoraCode/releases/download/linux-v1.4.34/SHA256SUMS.txt) | [Linux installation and upgrades](https://github.com/grant-ge/TitoraCode/releases/tag/linux-v1.4.34) |
| Windows 10 22H2 / 11 · Intel or AMD 64-bit · 1.4.34 | [Download EXE](https://github.com/grant-ge/TitoraCode/releases/download/windows-v1.4.34/TitoraCode-1.4.34-windows-x64-setup.exe) · [SHA-256](https://github.com/grant-ge/TitoraCode/releases/download/windows-v1.4.34/SHA256SUMS.txt) | [Unsigned installer](https://github.com/grant-ge/TitoraCode/releases/tag/windows-v1.4.34) |

Save your work and quit the previous version. All three platforms use the filename `SHA256SUMS.txt`. Put the matching installer and checksum file together in an empty directory.

- **macOS** · Run `shasum -a 256 -c SHA256SUMS.txt`. If verification succeeds, open the DMG and drag TitoraCode into Applications. Import your network profiles again if you are moving from Electron or Tauri Preview.
- **Ubuntu and Debian** · Run `sha256sum -c SHA256SUMS.txt && sudo apt install ./TitoraCode-1.4.34-linux-amd64.deb`.
- **The Windows installer is unsigned.** Windows may display a SmartScreen warning or block installation on managed devices. In PowerShell, run `Get-FileHash .\TitoraCode-1.4.34-windows-x64-setup.exe -Algorithm SHA256` and compare the result with the Windows checksum file before running setup. Installation requires administrator approval and may download WebView2. See [Windows setup and validation (Chinese)](docs/windows.zh-CN.md).

[macOS 1.4.35 TUN startup fix and installation checks](https://github.com/grant-ge/TitoraCode/releases/tag/macos-v1.4.35) · [1.4.34 release notes for all platforms (Chinese)](docs/releases/1.4.34.zh-CN.md)

[1.4.36 in development (Chinese)](docs/releases/1.4.36.zh-CN.md) adds live upload and download rates to the toolbar. On macOS it also adds a default browser setting and more specific TUN startup errors.

## Start an AI session

1. Open **Settings → CLI tools** to find Codex and Claude Code on your machine. If discovery misses an installation, use **Choose executable** to select a trusted file. On macOS you can also install and manage versions here. On Windows and Linux, install and sign in to each CLI separately.
2. Select **Check sign-in and environment** to see sign-in status, proxy settings and time zone. To use the verified exit time zone in new sessions, choose **Language and time zone → Detect from exit** and apply the change.
3. Open a project and click Codex or Claude Code in the status bar. After a region change, **Resume from history** opens the CLI picker in a new tab and leaves the original session running.

**Local** and **In app** on the status bar show which CLI will start the next session. Hover to check the path. Existing tabs retain their original source. Chat shows the source for the next message. If your local CLI works, you can skip the optional download.

![An existing in-app session and a new local session using sample data](docs/reviews/cli-session-source.en.png)

## Browser windows and profiles

- Click **Browser** to return to the default window. Shift-click to open another window, or press ⌘N or Ctrl+N in the browser. Windows in one profile share sign-ins.
- Use the arrow beside Browser or open **Settings → Browser** to create profiles with separate cookies, caches and sign-ins. Each can use a different network profile, node and region. Up to four separate profiles can run alongside the default one.

## Workspace and network

- Double-click a folder in the sidebar to start a session there. Click × on a project and confirm to stop the listed terminal tasks. Files and session history are preserved.
- Once connected, use **Test** beside the latency in the toolbar to check the current connection. See the [Ubuntu input and browser guide (Chinese)](docs/reviews/ubuntu-workspace.zh-CN.md).
- On macOS, closing the window keeps tasks running. Closing a tab ends its shell. Quitting the app ends all managed terminals.
- **Default browser profile** · The macOS stable build starts Titora Browser (Molio) on demand. The app proxy takes priority. When disconnected, the browser follows manual macOS proxy settings and exceptions per site. For PAC or WPAD, configure an explicit app proxy. Its home page shows the browser language and time zone, plus the exit IP and estimated time zone from GeoJS. Regular windows keep site data. CLI sign-ins use isolated temporary sessions. Choose a region or detect it from the proxy exit for new browser sessions and terminals.
- The workspace uses system networking by default. In Network settings, save named proxies and subscriptions, select a node, measure latency and verify the exit. Switch saved profiles from the toolbar. Refreshing a subscription leaves the saved copy intact until you save or apply it. The app proxy covers the default browser profile, new Chat turns and proxy-aware programs in new terminals.
- **Other macOS traffic.** Turn on Other workspace tools under Settings → Network → Routing to route CLI sign-in, tool installation and app updates through your node.

## Proxy settings

- **Routing** sends mainland China domains and known mainland IP addresses directly in Rules mode. Global mode defaults public traffic to the selected node. Both modes honor custom rules for domains, suffixes, IPs and networks.
- **Linux** · For device-wide split routing, choose Rules and Device TUN together in the toolbar network panel, then apply and authorize. Choose System proxy for apps that follow GNOME HTTP and HTTPS settings. Both use the saved routing policy. Quitting ends the session.
- **Ports & LAN (macOS)** provides an optional authenticated HTTP/SOCKS5 TCP proxy. Enable port 17897 or choose another available port such as 7897. LAN sharing requires separate confirmation. Only enable it on a trusted network.
- **This Mac** includes an experimental network service, off by default. Keep using app-only mode if you rely on Clash Verge or a VPN. Enable it under Network → This Mac, approve background access, then confirm system proxy or TUN separately. See [network scope and validation](docs/reviews/network-scope.zh-CN.md).

## Workspace controls

- **Choose a route.** The top-right toolbar shows the last verified exit latency beside the browser shortcut. Click the network status to change the node, proxy scope and routing mode together.
- **Keep drafts.** Network edits survive switching settings categories. Closing Settings prompts you to review unsaved changes. Chat drafts stay in memory per conversation until you send them, delete the conversation or quit the app.
- **Navigate the workspace.** Esc dismisses one layer at a time. Shift+Tab moves focus backward in dialogs. On narrow windows, opening Chat temporarily folds the sidebar. Check the project and time before confirming a history deletion.

## Development and verification

To run from source on macOS, install Node.js 22, stable Rust and Xcode Command Line Tools, then run the following from the repository root.

```sh
cd code
npm ci
npm run dev
```

Development and CI previews default to WebKit. To test the [Titora Browser build](code/helper/titora-browser/README.md) on Apple Silicon, run `npm run browser:build` and then `npm run browser:preview` from `code/`.

| Command | Purpose |
| --- | --- |
| `npm test`, `npx tsc --noEmit` | Run frontend tests and check types |
| `npm run test:features` | Check desktop APIs and packaging dependencies and report known platform differences |
| `npm run tauri:test`, `npm run tauri:check:tunnel` | Test the Rust host and tunnel service |
| `npm run tauri:test:ui` | Check control alignment, keyboard handling, drafts and confirmations in WebKit and Chrome |
| `npm run test:e2e` | Check window recovery and PTY continuity on a visible macOS desktop |
| `npm run tauri:smoke:network` | Exercise the workspace, offline login and local proxy fixtures |
| `npm run build` | Compile React and the Rust release binary |
| `npm run pack` | Package the app with Mihomo on macOS arm64, Linux amd64 and Windows x64 |
| `npm run dist` | Run release checks and build a local macOS arm64 preview DMG in `code/release/` |

The first development or packaging run on macOS arm64 or Linux amd64 downloads pinned Mihomo resources and verifies their SHA-256 hashes. For offline builds, set `TITORA_MIHOMO_ARCHIVES` to a directory containing the [expected archives and rules](code/build/bundle-mihomo.js).

The [build workflow](.github/workflows/build.yml) checks Windows compilation and produces an ad hoc signed, unnotarized macOS test image. It does not publish releases. See [architecture and validation results in Chinese](docs/tauri-preview.zh-CN.md).

## License

TitoraCode's own source is available under the [MIT License](LICENSE). Mihomo, its rules and the CLIs have their own licenses. The application includes the Mihomo license and source manifest.
