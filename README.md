# TitoraCode

**English** · [简体中文](README.zh-CN.md)

[![Build TitoraCode](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml/badge.svg)](https://github.com/grant-ge/TitoraCode/actions/workflows/build.yml)

TitoraCode is a desktop terminal workspace for Claude Code and Codex on macOS and Windows. Open a local project, switch between terminal tabs, and revisit earlier sessions. You can use the workspace without a TitoraCode account. Each CLI handles authentication for its own service.

## Download

**v1.4.13 preview** · [macOS · Apple Silicon (.dmg)](https://github.com/grant-ge/TitoraCode/releases/download/v1.4.13/TitoraCode-1.4.13-macOS-arm64.dmg) · [Windows · x64 (.exe)](https://github.com/grant-ge/TitoraCode/releases/download/v1.4.13/TitoraCode-1.4.13-Windows-x64.exe)

The macOS preview is ad-hoc signed and has not been notarized. The Windows installer is unsigned. [Release notes and checksums](https://github.com/grant-ge/TitoraCode/releases/tag/v1.4.13)

## Getting started

1. Download the preview above. On macOS, open the DMG and drag TitoraCode into Applications. On Windows, run the installer.
2. Open a project folder and start a terminal. Public macOS builds include Codex, and you can install Claude Code from the app. Windows downloads both CLIs on demand. CLI and developer tool downloads use the existing mirror services.
3. To use your own proxy, open **Settings → Network**, enter the proxy address, choose a region, and enable the profile. TitoraCode saves it on your machine. Terminals use the system network by default.

After a network change, existing terminals stay open and show a **Previous environment** indicator. Open a new terminal to use the new network, language, and time zone. If you are moving from Inkess Code, reopen your project folders and configure your network profile in TitoraCode, which uses its own application ID and data directory.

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

## Building installers

GitHub Actions builds both installers on pushes to `main`, on pull requests, and on manual runs. Signed-in GitHub users can also download development builds from the Artifacts section of a successful run for 14 days. The macOS CI build uses an ad-hoc signature. The Windows CI build is unsigned.

To build a Developer ID–signed DMG locally, install the Rust targets and build the helper from the repository root, then package the app.

```sh
rustup target add aarch64-apple-darwin x86_64-apple-darwin
bash scripts/build-helper.sh
cd code
npm run dist:mac:local
```

The signing step uses a Developer ID Application certificate from your macOS keychain. Set `CSC_NAME` to select an identity. Set `TITORACODE_PUBLIC_BUILD=1` to match the CLI selection in public builds. Personal macOS builds download both Codex and Claude Code and verify the archives before bundling them.

## License

TitoraCode's own source code is available under the [MIT License](LICENSE). The macOS installer includes Codex's [Apache 2.0 license](code/resources/licenses/codex/LICENSE) and [notices](code/resources/licenses/codex/NOTICE). Claude Code, Electron, network rule sets, and other third-party components retain their own terms. [Claude Code terms](https://code.claude.com/docs/en/legal-and-compliance)
