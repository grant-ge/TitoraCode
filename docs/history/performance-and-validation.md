# Workspace performance and macOS package validation

> Archived. For the current build and validation commands, see the [README](../../README.md).

## Why keep Electron

In the notarized 1.4.14 Apple Silicon app, the two bundled CLIs account for 741.5 MiB of the 1,044.4 MiB installed payload. Replacing the desktop framework would still leave those executables to distribute. The current build keeps Electron, compresses the outer disk image with LZMA (ULMO), and packages renderer libraries through Vite. Both CLIs remain executable offline as soon as the app is copied.

| Apple Silicon artifact | Size | How it was measured |
| --- | ---: | --- |
| Published 1.4.14 DMG | 425.1 MiB | Developer ID–signed, notarized download |
| Same release image converted to ULMO | 311.5 MiB | Decompressed disk sectors matched the published image |
| Local validation DMG with the updated app | 306.9 MiB | Ad-hoc app in an HFS image produced with `hdiutil makehybrid` and converted to ULMO |
| Signed and stapled 1.4.15 DMG | 307.6 MiB | 322,521,320 bytes in the final ULMO image after Apple notarization |
| Signed and stapled 1.4.16 DMG | 307.5 MiB | 322,485,957 bytes after Apple notarization |

The packaged `app.asar` fell from 40.2 to 11.1 MiB. The final 1.4.15 image is about 27.6% smaller than the published 1.4.14 image.

## Runtime behavior and regression checks

The [resource lifecycle and validation notes](resource-lifecycle.zh-CN.md) cover the post-1.4.15 changes, the macOS node-pty build patch, desktop measurements and the optional soak test.

| Area | Behavior to preserve | Checks in `code/tests/` |
| --- | --- | --- |
| Live terminals | Each shell pauses when its renderer falls behind. Reloading the renderer reconnects to surviving shells and replays recent output. | `unit/pty-flow-integration.test.ts`, `e2e/output-recovery.test.ts` |
| Session recording | Writes are asynchronous. A 512 KiB pending-write budget and 10 MiB per-session cap bound recording costs. History flags incomplete recordings. | `unit/recording-drain.test.ts` |
| File browsing | A directory page returns up to 500 visible entries. Text pages deliver up to 64 KiB, with smaller slices for long lines. | `unit/fs-list-dir.test.ts` |
| Chat | Older messages load in pages. Oversized stream records produce a request-level error. | `unit/chat-history-pages.test.ts`, `unit/chat-stream-parser.test.ts` |

On a local Apple Silicon machine, four concurrent terminals delivered 100 MiB of combined output in order, verified by checksum. The first 500 entries of a 100,000-file directory took about 40 ms to enumerate. A sparse 1 GiB single-line file returned consecutive 16 KiB preview slices. These measurements cover local I/O and output delivery. Interactive latency under sustained load needs a separate desktop measurement.

## Release checks

Run the unit tests, type check and build from `code/` as described in the [README](../../README.md#development-and-verification). On macOS, use a logged-in desktop session for Playwright.

### 1.4.16 local release verification

The Apple Silicon image was built from [98b55cb](https://github.com/grant-ge/TitoraCode/commit/98b55cbe586190ebb171a01fead4b25a50c4e963) and tested on macOS 26.2. The [macOS and Windows workflow](https://github.com/grant-ge/TitoraCode/actions/runs/49080809240) passed after a test-only change to normalize Windows paths and wait for focus in history.

- TypeScript, the Electron build, 232 unit tests, 15 Rust tests and eight desktop regression cases passed locally. The network tests used simulated exits.
- Apple accepted the Developer ID–signed DMG. The stapled ticket and disk image checksum passed validation. Gatekeeper accepted both the DMG and the app copied from the read-only mount. The app passed deep, strict signature verification. The packaged PTY module and spawn helper matched the locally patched binaries by build UUID.
- A fresh profile located and ran the bundled Claude Code 2.1.337 and Codex 0.175.0 without installing tools. The signed network helper reported 0.2.2.
- After 50 real shell open/close cycles, the main process still had 74 file descriptors. Managed process, output channel, recording and statistics counts returned to zero. Three Bash runs with 40,000 output lines each preserved the shell and accepted the next command after history and reload. These runs waited for the history search field to receive focus. The [validation notes](resource-lifecycle.zh-CN.md) document a separate timing issue when pressing Escape immediately.

This SHA-256 identifies the local notarized image. CI generates separate test artifacts.

```text
710106ce1ced9ce9b516b954560f288e8035e1084fb3e3de274d3ab556e9e6c5  TitoraCode-1.4.16-arm64.dmg
```

### 1.4.15 local release verification

The Apple Silicon build from [a85b721](https://github.com/grant-ge/TitoraCode/commit/a85b721eea7e77f95ac15674be01550e471d370d) passed the following checks on macOS 26.2.

- TypeScript, Electron build, 220 unit tests, 12 Rust helper tests and six desktop regression cases passed. The network cases used simulated exits with real local shells.
- Apple accepted the signed DMG. The stapled ticket, disk image checksum and Developer ID signatures passed validation. Gatekeeper accepted both the DMG and the application copied from the read-only mounted image.
- The packaged app reached a ready workspace with a fresh profile. The bundled CLI test ran Claude Code 2.1.337 and Codex 0.175.0 without installing additional tools. This check did not exercise authenticated model requests.

The following SHA-256 applies to this exact notarized image. Rebuilding or signing again can change the checksum.

```text
7f6c8e02849a7ae5ce1e6bc5e256aee56dcbf25783670f905ee39e5352418ac6  TitoraCode-1.4.15-arm64.dmg
```

The [build workflow](../../.github/workflows/build.yml) runs the desktop recovery tests, verifies and mounts the generated DMG, copies the app, checks its signature and exercises both bundled CLIs. For a public macOS release, also verify the Developer ID signature and notarization of the final artifact, then download it, drag the app into Applications from Finder and start both CLIs offline. Record which macOS versions passed, including the oldest supported version.
