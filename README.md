# TitoraCode

**English** · [简体中文](README.zh-CN.md)

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode is a desktop terminal workspace for Claude Code and Codex on macOS and Windows. Open a local project, switch between terminal tabs, and revisit earlier sessions. You can use the workspace without a TitoraCode account. Each CLI handles authentication for its own service.

## Download

- **macOS 1.4.15 (Apple Silicon)**. Developer ID signed and notarized by Apple. [Download DMG](https://github.com/grant-ge/TitoraCode/releases/download/macos-v1.4.15/TitoraCode-1.4.15-arm64.dmg) · [Release notes and checksums](https://github.com/grant-ge/TitoraCode/releases/tag/macos-v1.4.15)
- **Windows 1.4.13 preview (x64)**. The installer is unsigned. [Download EXE](https://github.com/grant-ge/TitoraCode/releases/download/v1.4.13/TitoraCode-1.4.13-Windows-x64.exe) · [Release notes and checksums](https://github.com/grant-ge/TitoraCode/releases/tag/v1.4.13)

## Getting started

1. Download the installer for your platform. On macOS, open the DMG and drag TitoraCode into Applications. On Windows, run the installer.
2. Open a project folder and start a terminal. Starting with v1.4.14, Apple Silicon builds include Claude Code and Codex. You can run `claude` or `codex` immediately. Windows fetches missing CLIs and developer tools during setup.
3. To use your own proxy, open **Settings → Network**, enter the proxy address, choose a region, and enable the profile. TitoraCode saves it on your machine. Terminals use the system network by default.

Existing terminals retain their startup language and time zone. Their traffic still follows changes to system routing. If you are moving from Inkess Code, reopen your project folders and configure your network profile in TitoraCode, which uses its own application ID and data directory.

## What's new in 1.4.16

- **Terminal stability**. Fixed a macOS descriptor leak that could prevent new shells from starting after repeated use. The cursor stops blinking after four seconds of inactivity.
- **Workspace recovery**. On macOS, closing the workspace keeps running tasks alive. Reopening it replays recent terminal output. Closing a tab ends its shell. Quitting the app stops managed tasks.
- **Network recovery**. The main process manages reconnects. The network helper releases only resources it owns and reports and retries failed DNS cleanup. Upgrading to helper 0.2.2 may require administrator approval.
- **Chat**. Codex can resume threads and load earlier messages. Stricter default permissions may block actions that require additional approval. Chat keeps the workspace directory if it cannot confirm the task has exited.

[Resource budgets, stress test results and reproduction steps in Chinese](docs/resource-lifecycle.zh-CN.md)

## What's new in 1.4.15

- **Network switching** shows preparation, switching and verification progress. You can cancel a connection attempt or restore your last working profile. A failed subscription lookup leaves the current connection in place.
- **Terminal switching** returns to the last live shell in each project. Choose another shell from the sidebar, or reopen an exited shell. When time zone or language settings change, you can keep working or open a new terminal in the same directory. The new shell starts a separate CLI session.
- **System network detection** can match new shells to a VPN exit without enabling a TitoraCode proxy. See the [settings screenshot](docs/network-detection.png) and [switching behavior and measurements in Chinese](docs/workspace-continuity.zh-CN.md).

### Using a VPN on your computer

Leave TitoraCode network enhancement off and select **Settings → Network → Enable detection**. Click the network indicator to compare the system and Shell exits. New processes use the Shell exit time zone by default. You can override the IANA time zone or opt into language matching. Enabling a TitoraCode proxy pauses detection and gives the proxy region priority.

By default TitoraCode checks both paths with [GeoJS](https://www.geojs.io/docs/v1/endpoints/geo/) at startup, on network interface changes and wake, and every five minutes. Failed checks retry after 30 seconds. The optional IPv4 and IPv6 comparison also contacts Cloudflare. Each service sees the public IP of the request. Reports stay in memory and the interface shows masked addresses. Turn detection off to return to system settings.

The Shell check uses the CLI launch environment. Shell profiles and VPN rules for different apps or domains may route Claude and Codex differently. If auto-detection cannot determine a time zone, new shells use the system time zone.

### Terminals and files

- Close a terminal from its tab. Opening History keeps live terminals running. If the workspace reloads while the app is running, it reconnects to surviving shells and replays recent output. History marks incomplete recordings.
- Expand a large folder to see up to 500 entries at a time. Text previews load in pages, and long lines use plain text. Chat history opens at the most recent messages and lets you load older messages on demand.
- Apple Silicon builds use LZMA compression for the DMG. Both bundled CLIs run directly from the installed app. See the [measurements and release checks](docs/performance-and-validation.md).

## Local development

Use Node.js 22.21.1 or a compatible Node.js 22 release. Install the Xcode Command Line Tools on macOS or Visual Studio Build Tools with C++ support on Windows.

```sh
cd code
npm ci
npm run dev
```

Run these checks from `code/`.

| Command | What it checks |
| --- | --- |
| `npm test` | Runs the unit tests. |
| `npx tsc --noEmit` | Checks TypeScript types. |
| `npm run build` | Compiles the Electron main process, preload scripts, and renderer. |
| `npx playwright test tests/e2e/accountless.test.ts` | After building on macOS, verifies that switching networks preserves the existing terminal session. |
| `npx playwright test tests/e2e/output-recovery.test.ts` | After building on macOS, verifies that a shell producing heavy output survives a visit to History and a workspace reload. |

## Building installers

GitHub Actions builds both installers on pushes to `main`, on pull requests, and on manual runs. Signed-in GitHub users can also download development builds from the Artifacts section of a successful run for 14 days. The macOS CI build uses an ad-hoc signature. The Windows CI build is unsigned.

To build a Developer ID–signed DMG locally, install the Rust targets and build the helper from the repository root, then package the app.

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bash scripts/build-helper.sh
cd code
npm run dist:mac:local
```

The signing step uses a Developer ID Application certificate from your macOS keychain. Set `CSC_NAME` to select an identity. Apple Silicon builds verify both upstream CLI archives and include their binaries and license files. The local script skips notarization. For distribution, submit the signed DMG to Apple, staple and validate the accepted ticket, then compute the checksum of the final DMG.

## License

TitoraCode's own source code is available under the [MIT License](LICENSE). The macOS installer includes Codex's [Apache 2.0 license](code/resources/licenses/codex/LICENSE) and [notices](code/resources/licenses/codex/NOTICE). Claude Code, Electron, network rule sets, and other third-party components retain their own terms. [Claude Code terms](https://code.claude.com/docs/en/legal-and-compliance)
