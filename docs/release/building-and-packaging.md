# Building and Packaging

## Web Application (`dist/`)

The browser bundle is compiled as a classic IIFE (`dist/synod.js`, `dist/synod.css`, `dist/index.html`, `dist/favicon.svg`) because local `file://` opens and strict CSP environments forbid cross-module script assumptions.

```sh
npm ci --ignore-scripts
npm run build:web
```

`npm run build:web` runs `vite build --mode browser`, targeting [`apps/web/src/main.tsx`](../../apps/web/src/main.tsx) and [`apps/web/index.html`](../../apps/web/index.html) with zero Electron or Node.js modules.

## Standalone Embedded Rust Executable

[`engine/crates/synod-web/build.rs`](../../engine/crates/synod-web/build.rs) embeds the four browser artifacts from `SYNOD_WEB_DIST` (defaulting to `../../../dist`) when built with `--features embed-ui`, rewriting only `connect-src 'none'` -> `connect-src 'self'` and injecting `<script src="/bootstrap.js"></script>` into `index.html`.

```sh
npm run build:embedded -- --release
```

Or manually:

```sh
npm run build:web
cargo build --release --manifest-path engine/Cargo.toml -p synod-cli --features embed-ui
```

- **Windows output:** `engine/target/release/synod.exe` (verified release build: `12,275,200` bytes on `x86_64-pc-windows-gnu`).
- **Unix output:** `engine/target/release/synod` (self-contained; requires no `node_modules/`, `dist/`, or Electron at runtime).

## Legacy Electron Build (`dist-electron/`)

```sh
npm run build:electron
```

Emits:
- `dist-electron/main.js` (main process from [`apps/electron/main/main.ts`](../../apps/electron/main/main.ts))
- `dist-electron/preload.cjs` (sandboxed preload from [`apps/electron/preload/preload.ts`](../../apps/electron/preload/preload.ts))
- `dist-electron/renderer/` (`index.html`, `synod.js`, `synod.css`, `favicon.svg` from [`apps/electron/renderer/`](../../apps/electron/renderer))

## Platform Compatibility Summary

| Target | Web server (`synod ui`) | Rust runtime (`synod-runtime`) | Legacy Electron |
| --- | --- | --- | --- |
| **Windows x64** | Built & verified (`ShellExecuteW`, `Ctrl+C`/`Ctrl+Break`, exclusive SQLite). | Built & verified (`CreateProcess` suspended + Job Object kill-on-close, `Global\Synod.Workspace.v1.*` kernel event lock). | Built & unit-tested; native PTY tested via mocked/ConPTY hooks. |
| **Linux** | Code implemented (`/usr/bin/gio open`, `SIGTERM`, `0700` data dir); **unverified natively on this Windows host**. | Code implemented (`setsid`/process group, `waitid(WNOWAIT)` + `SIGKILL`, `O_DIRECTORY | O_NOFOLLOW` `try_lock`); **unverified natively here**. | `node-pty` & Linux keyring prerequisites documented; **unverified natively here**. |
| **macOS** | Code implemented (`/usr/bin/open`, `~/Library/Application Support`); **unverified natively here**. | Shares Unix process-group & `try_lock` paths; **unverified natively here**. | Code paths present; **unverified natively here**. |

## Release Automation

- CI workflow: [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) validates frontend typecheck, lint, Vitest, web/Electron builds, Cargo workspace tests, Clippy, `embed-ui` tests, and release builds on `ubuntu-latest` and `windows-latest`.
- Automated installer/release packaging (MSI, DMG, AppImage, `cargo-dist`, or signed GitHub Releases) and `npm` CLI wrapper publishing are **not yet configured**.
