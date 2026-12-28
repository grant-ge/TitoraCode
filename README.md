# TitoraCode

**English** · [简体中文](README.zh-CN.md)

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode is a local terminal workspace built with Tauri 2, Rust and React. Open projects, browse files, switch between terminals and revisit earlier sessions. Claude Code and Codex handle their own authentication. No workspace account is required.

## Getting started

On Apple Silicon Macs running macOS 13 or later, download the DMG from [GitHub Releases](https://github.com/grant-ge/TitoraCode/releases/latest) and drag TitoraCode into Applications. Save your work and quit the old app before upgrading. If you are upgrading from Electron or Tauri Preview, import your network profiles again. Use your existing CLI installations or install them in Settings.

**Ubuntu / Debian (amd64)** · Version 1.4.32 adds local CLI discovery, sign-in checks and a session history picker. Version 1.4.31 puts exit latency, network controls and the browser in the top-right toolbar. Version 1.4.30 removes the six-tab limit. Version 1.4.29 adds a separate Titora Browser launcher. Choose Settings → Browser to make it the default for web links. Version 1.4.27 adds GNOME proxy recovery after an interrupted shutdown. Version 1.4.26 fixed browser startup on Ubuntu 26.04 when GTK 3 and GTK 4 coexist. Download `TitoraCode-Linux-amd64` from a successful [Linux workflow run](https://github.com/grant-ge/TitoraCode/actions?query=branch%3Apreview%2Flinux-amd64). See the [Linux guide in Chinese](docs/linux.zh-CN.md) for installation, upgrades and platform differences.

To run from source on macOS, install Node.js 22, stable Rust and Xcode Command Line Tools, then run the following from the repository root.

```sh
cd code
npm ci
npm run dev
```

- In Settings → AI tools, check the detected executable, version and sign-in status or choose a trusted local installation. Launch Codex or Claude Code from the status bar. macOS also supports managed versions. On Linux, install and sign in to each CLI separately.
- On macOS, closing the window keeps tasks running. Closing a tab ends its shell. Quitting the app ends all managed terminals.
- **Built-in browser** · The macOS stable build starts Titora Browser (Molio) on demand. The app proxy takes priority. When disconnected, the browser follows manual macOS proxy settings and exceptions per site. For PAC or WPAD, configure an explicit app proxy. Its home page shows the browser language and time zone, plus the exit IP and estimated time zone from GeoJS. Regular windows keep site data. CLI sign-ins use isolated temporary sessions. Choose a region or detect it from the proxy exit for new browser sessions and terminals.
- The workspace uses system networking by default. In Network settings, save named proxies and subscriptions, select a node, measure latency and verify the exit. Switch saved profiles from the toolbar. Refreshing a subscription leaves the saved copy intact until you save or apply it. The app proxy covers the built-in browser, new Chat turns and proxy-aware programs in new terminals. After changing regions, open the CLI history picker in a new tab to resume a saved session with the new environment.
- **Upgrading from 1.4.18 on macOS?** Turn on Other workspace tools under Settings → Network → Routing to route CLI sign-in, tool installation and app updates through your node.

## Proxy settings

- **Routing** sends mainland China domains and known mainland IP addresses directly in Rules mode. Global mode defaults public traffic to the selected node. Both modes honor custom rules for domains, suffixes, IPs and networks.
- **Linux** · For device-wide split routing, choose Rules and Device TUN together in the toolbar network panel, then apply and authorize. Choose System proxy for apps that follow GNOME HTTP and HTTPS settings. Both use the saved routing policy. Quitting ends the session.
- **Ports & LAN (macOS)** provides an optional authenticated HTTP/SOCKS5 TCP proxy. Enable port 17897 or choose another available port such as 7897. LAN sharing requires separate confirmation. Only enable it on a trusted network.
- **This Mac** includes an experimental network service, off by default. Keep using app-only mode if you rely on Clash Verge or a VPN. Enable it under Network → This Mac, approve background access, then confirm system proxy or TUN separately. See [network scope and validation](docs/reviews/network-scope.zh-CN.md).

![Proxy settings](docs/reviews/network-policy.png)

## Workspace and network settings

- **Choose a route.** In Settings → Network, test latency and select a node. Compare the active and pending nodes before applying the change. You can also pick a node in the toolbar network panel and apply the change.
- **Keep drafts.** Network edits survive switching settings categories. Closing Settings prompts you to review unsaved changes. Chat drafts stay in memory per conversation until you send them, delete the conversation or quit the app.
- **Navigate the workspace.** Esc dismisses one layer at a time. Shift+Tab moves focus backward in dialogs. On narrow windows, opening Chat temporarily folds the sidebar. Check the project and time before confirming a history deletion.

![Active and pending nodes in Network settings](docs/reviews/network-layout.png)

## Development and verification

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
| `npm run pack` | Package the app with Mihomo on macOS arm64 and Linux amd64 |
| `npm run dist` | Run release checks and build a local macOS arm64 preview DMG in `code/release/` |

The first development or packaging run on macOS arm64 or Linux amd64 downloads pinned Mihomo resources and verifies their SHA-256 hashes. For offline builds, set `TITORA_MIHOMO_ARCHIVES` to a directory containing the [expected archives and rules](code/build/bundle-mihomo.js).

The [build workflow](.github/workflows/build.yml) checks Windows compilation and produces an ad hoc signed, unnotarized macOS test image. It does not publish releases. See [architecture and validation results in Chinese](docs/tauri-preview.zh-CN.md).

## License

TitoraCode's own source is available under the [MIT License](LICENSE). Mihomo, its rules and the CLIs have their own licenses. The application includes the Mihomo license and source manifest.
