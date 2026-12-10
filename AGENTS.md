# Repository Guidelines

## Project structure

TitoraCode is an Electron desktop app for running Claude Code and Codex terminals. Paths below are relative to the repository root.

- `code/src/main/` owns terminal processes and native integrations. Expose renderer-facing operations through the IPC bridge in `code/src/preload/`.
- `code/src/renderer/` contains React views and Zustand stores. Start with `TerminalApp.tsx` when changing the main terminal UI.
- `code/helper/` contains the Rust network helper. App icons and bundled network rules live in `code/resources/`.
- `scripts/` contains packaging and release tools. The public build workflow lives in `.github/workflows/build.yml`.

## Local development

From the repository root, run `cd code` before using npm.

| Command | Purpose |
| --- | --- |
| `npm ci` | Install locked dependencies and rebuild the native `node-pty` module for Electron. |
| `npm run dev` | Launch the desktop app with the development server. |
| `npm run build` | Compile the main, preload, and renderer bundles into `out/`. |
| `npm run pack` | Build an unpacked application for local inspection. |

## Coding style

Follow the existing TypeScript style with two-space indentation, single quotes, and omitted trailing semicolons. Use PascalCase for React components and their files, as in `TerminalView.tsx`, and camelCase for functions and hooks. Keep new IPC signatures compatible across the main process, preload bridge, and renderer. The TypeScript configuration enables strict checking.

## Testing

Place Vitest unit tests in `code/tests/unit/` using descriptive names such as `auth-session-cleanup.test.ts`. Run `npm test` for the unit suite or `npm run test:watch` while iterating. Vitest has no configured coverage threshold.

Place Playwright desktop flows in `code/tests/e2e/` using the same `*.test.ts` suffix. Run `npm run build && npm run test:e2e` after changing a flow so Playwright launches the updated Electron bundles.

## Commits and pull requests

Use the short, imperative subjects found in Git history, such as `fix: preserve terminals across login redirects`. Add a scope when helpful, as in `docs(helper): update future auth identity`. In a pull request, describe the changed behavior, link any related issue, and list the checks you ran. Include a screenshot for visible UI changes.
