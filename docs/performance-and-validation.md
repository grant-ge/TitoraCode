# Workspace performance and macOS package validation

## Why keep Electron

In the notarized 1.4.14 Apple Silicon app, the two bundled CLIs account for 741.5 MiB of the 1,044.4 MiB installed payload. Replacing the desktop framework would still leave those executables to distribute. The current build keeps Electron, compresses the outer disk image with LZMA (ULMO), and packages renderer libraries through Vite. Both CLIs remain executable offline as soon as the app is copied.

| Apple Silicon artifact | Size | How it was measured |
| --- | ---: | --- |
| Published 1.4.14 DMG | 425.1 MiB | Developer ID–signed, notarized download |
| Same release image converted to ULMO | 311.5 MiB | Decompressed disk sectors matched the published image |
| Local validation DMG with the updated app | 306.9 MiB | Ad-hoc app in an HFS image produced with `hdiutil makehybrid` and converted to ULMO |

The packaged `app.asar` fell from 40.2 to 11.1 MiB. Final download size should be measured again on the signed and stapled release image.

## Runtime behavior and regression checks

| Area | Behavior to preserve | Checks in `code/tests/` |
| --- | --- | --- |
| Live terminals | Each shell pauses when its renderer falls behind. Reloading the renderer reconnects to surviving shells and replays recent output. | `unit/pty-flow-integration.test.ts`, `e2e/output-recovery.test.ts` |
| Session recording | Writes are asynchronous. A 512 KiB pending-write budget and 10 MiB per-session cap bound recording costs. History flags incomplete recordings. | `unit/recording-drain.test.ts` |
| File browsing | A directory page returns up to 500 visible entries. Text pages deliver up to 64 KiB, with smaller slices for long lines. | `unit/fs-list-dir.test.ts` |
| Chat | Older messages load in pages. Oversized stream records produce a request-level error. | `unit/chat-history-pages.test.ts`, `unit/chat-stream-parser.test.ts` |

On a local Apple Silicon machine, four concurrent terminals delivered 100 MiB of combined output in order, verified by checksum. The first 500 entries of a 100,000-file directory took about 40 ms to enumerate. A sparse 1 GiB single-line file returned consecutive 16 KiB preview slices. These measurements cover local I/O and output delivery. Interactive latency under sustained load needs a separate desktop measurement.

## Release checks

Run the unit tests, type check and build from `code/` as described in the [README](../README.md#local-development). On macOS, use a logged-in desktop session for Playwright. The local validation run stopped in AppKit application registration before Playwright reached a window. The cause of that startup abort remains unconfirmed.

The [build workflow](../.github/workflows/build.yml) runs the desktop recovery tests, verifies and mounts the generated DMG, copies the app, checks its signature and exercises both bundled CLIs. For a public macOS release, also verify the Developer ID signature and notarization of the final artifact, then download it, drag the app into Applications from Finder and start both CLIs offline. Record which macOS versions passed, including the oldest supported version.
