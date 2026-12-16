# Repository Guidelines

## Project structure

TitoraCode is a Tauri 2 desktop app with a Rust host and React UI for running Claude Code and Codex terminals. Paths below are relative to the repository root.

- `code/src/renderer/` contains React views and Zustand stores. Start with `TerminalApp.tsx` when changing the main terminal UI.
- `code/src-tauri/src/` owns the Rust desktop host. Its React adapter lives in `code/src/renderer/tauri/`. Keep wire types in `code/src/shared/`.
- `code/helper/tunnel/` contains the Rust network helper. Icons live in `code/resources/`. The build verifies Mihomo and its rules in `code/build/bundle-mihomo.js`.
- `scripts/` contains packaging and release tools. The public build workflow lives in `.github/workflows/build.yml`.

## Architecture and reliability

For each change, consider how the next upgrade affects the host, shared contracts and UI. Prefer small modules with explicit resource ownership. Choose an approach based on maintainability, idle cost, peak resource use and failure recovery.

Keep blocking work off the UI thread. Bound queues, concurrency and retained data. Define cancellation, cleanup and recovery for resources the change introduces. Test relevant failure paths such as slow consumers, unavailable services, corrupt data, reloads and shutdown during active work. For performance claims, record the workload, comparable measurements and any unverified assumptions.

## Local development

From the repository root, run `cd code` before using npm.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install locked frontend and build dependencies. |
| `npm run dev` | Build the React app and start the Rust workspace. |
| `npm run build` | Compile the frontend and Rust release binary. |
| `npm run pack` | Package the Tauri app, including Mihomo on macOS arm64. |
| `npm run dist` | Verify and build a local macOS arm64 preview DMG. |
| `npm run tauri:test` | Run native Rust tests. |
| `npm run tauri:smoke:network` | Exercise the macOS WebView, PTYs, chat and local Mihomo fixtures. |

## Coding style

Follow the existing TypeScript style with two-space indentation, single quotes, and omitted trailing semicolons. Use PascalCase for React components and their files, as in `TerminalView.tsx`, and camelCase for functions and hooks. Match Rust commands to the typed adapters in `code/src/renderer/tauri/`. The adapter defines the renderer API. The TypeScript configuration enables strict checking.

## Testing

Place Vitest unit tests in `code/tests/unit/` using descriptive names such as `tauri-network.test.ts`. Run `npm test` for the unit suite or `npm run test:watch` while iterating. Vitest has no configured coverage threshold.

Place native desktop flows under `code/src-tauri/tests/` and their drivers in `code/tests/bench/`. Run `npm run build && npm run test:e2e` on a visible macOS desktop for recovery tests. Use `npm run tauri:test:viewport -- --both --lifecycle` for Chrome and WebKit. See `docs/tauri-preview.zh-CN.md` for prerequisites.

## Commits and pull requests

Use the short, imperative subjects found in Git history, such as `fix: preserve terminals across login redirects`. Add a scope when helpful, as in `docs(helper): update future auth identity`. In a pull request, describe the changed behavior, link any related issue, and list the checks you ran. Include a screenshot for visible UI changes.
