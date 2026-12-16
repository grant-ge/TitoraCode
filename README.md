# TitoraCode

**English** · [简体中文](README.zh-CN.md)

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode is a local terminal workspace built with Tauri 2, Rust and React. Open projects, browse files, switch between terminals and revisit earlier sessions. Claude Code and Codex handle their own authentication. No workspace account is required.

## Getting started

On Apple Silicon Macs, download the DMG from [GitHub Releases](https://github.com/grant-ge/TitoraCode/releases/latest) and drag TitoraCode into Applications. Save your work and quit the old app before upgrading. If you are upgrading from Electron or Tauri Preview, import your network profiles again. Use your existing CLI installations or install them in Settings.

To run from source, install Node.js 22, stable Rust and Xcode Command Line Tools, then run the following from the repository root.

```sh
cd code
npm ci
npm run dev
```

- Open a project and run `claude` or `codex` in the terminal. Check CLI settings for available versions and installation options.
- On macOS, closing the window keeps tasks running. Closing a tab ends its shell. Quitting the app ends all managed terminals.
- The workspace uses system networking by default. In Network settings, save named proxies and subscriptions, select a node, measure latency and verify the exit. Switch saved profiles from the status bar. Refreshing a subscription leaves the saved copy intact until you save or apply it. The app proxy applies to clients that honor proxy variables in new terminals and chat. Reopen a terminal to pick up a new route.
- Device TUN requires a separately installed signed service and explicit confirmation. The 1.4.18 release DMG and local preview both omit that service.

## Workspace and network settings in 1.4.18

- **Choose a route.** In Settings → Network, test latency and select a node. Compare the active and pending nodes before applying the change. For a quick switch, select a node or choose “Switch to fastest” in the status bar network menu.
- **Keep drafts.** Network edits survive switching settings categories. Closing Settings prompts you to review unsaved changes. Chat drafts stay in memory per conversation until you send them, delete the conversation or quit the app.
- **Navigate the workspace.** Esc dismisses one layer at a time. Shift+Tab moves focus backward in dialogs. On narrow windows, opening Chat temporarily folds the sidebar. Check the project and time before confirming a history deletion.

![Active and pending nodes in Network settings](docs/reviews/network-layout.png)

## Development and verification

| Command | Purpose |
| --- | --- |
| `npm test`, `npx tsc --noEmit` | Run frontend tests and check types |
| `npm run tauri:test`, `npm run tauri:check:tunnel` | Test the Rust host and tunnel service |
| `npm run tauri:test:ui` | Check control alignment, keyboard handling, drafts and confirmations in WebKit and Chrome |
| `npm run test:e2e` | Check window recovery and PTY continuity on a visible macOS desktop |
| `npm run tauri:smoke:network` | Exercise the workspace, offline login and local proxy fixtures |
| `npm run build` | Compile React and the Rust release binary |
| `npm run pack` | Package the desktop app, including Mihomo on Apple Silicon macOS |
| `npm run dist` | Run release checks and build a local macOS arm64 preview DMG in `code/release/` |

The first development or packaging run on Apple Silicon downloads pinned Mihomo resources and verifies their SHA-256 hashes. For offline builds, set `TITORA_MIHOMO_ARCHIVES` to a directory containing the [expected archives and rules](code/build/bundle-mihomo.js).

The [build workflow](.github/workflows/build.yml) checks Windows compilation and produces an ad hoc signed, unnotarized macOS test image. It does not publish releases. See [architecture and validation results in Chinese](docs/tauri-preview.zh-CN.md).

## License

TitoraCode's own source is available under the [MIT License](LICENSE). Mihomo, its rules and the CLIs have their own licenses. The application includes the Mihomo license and source manifest.
