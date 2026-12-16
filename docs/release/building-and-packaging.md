# Building and Packaging

Related release documentation:
- [Windows User Guide](windows-user-guide.md)
- [Clean-Checkout Release Verification Procedure](clean-checkout-verification.md)
- [v0.1.0 Release Notes](../../RELEASE_NOTES.md)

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

### Windows Toolchain & Temporary Zig Opt-In

`scripts/build-embedded.mjs` resolves environment keys case-insensitively on Windows (preserving mixed-case `Path` without duplicate `Path`/`PATH` entries) and discovers `cargo` from `CARGO`, `PATH`, `CARGO_HOME\bin`, or `~/.cargo/bin`.

For Windows C/C++ native crate compilation (such as `libsqlite3-sys`):
1. Explicit user `SYNOD_RUST_TOOLCHAIN`, `RUSTUP_TOOLCHAIN`, or `CC` overrides are always respected.
2. Otherwise standard **MSVC Build Tools** (`cl.exe`, `VCINSTALLDIR`/`VCToolsInstallDir`, or Visual Studio `vswhere.exe`) is used.
3. Otherwise standard **MinGW-w64** (`gcc.exe` + `ar.exe` on `PATH`) is used with `+stable-gnu`.
4. **Temporary agent-installed Zig wrappers (`%TEMP%\synod-tools`) are disabled by default** so distributable builds never depend silently on temporary tooling. Only when neither MSVC nor MinGW is installed can a local developer explicitly opt in via `--use-temp-zig`, `SYNOD_USE_TEMP_ZIG=1`, or `SYNOD_ZIG_TOOLS_DIR=<path>`.

- **Windows output:** `engine/target/release/synod.exe` (self-contained single executable; requires no `node_modules/`, `dist/`, or Electron at runtime).
- **Unix output:** `engine/target/release/synod`.

## Windows Release Archive (`scripts/package-release.mjs`)

After a clean integrated release build (`npm run build:embedded -- --release`), package the Windows release zip and checksums:

```sh
node scripts/package-release.mjs
```

Produces inside `release/` (gitignored/excluded from source commits):
- `synod-v<version>-windows-x64.zip` containing only `synod.exe`, `README.txt`, `LICENSE-MIT`, `LICENSE-APACHE`, and `THIRD_PARTY_NOTICES.txt`
- `SHA256SUMS.txt` containing the lowercase SHA-256 checksum for the archive

Safety checks built into `package-release.mjs`:
- Refuses to package a stale `synod.exe` whose modification timestamp is older than source files under `apps/web/`, `packages/ui/`, `packages/shared/`, or `engine/crates/` (unless `--allow-stale` is explicitly passed for local dry-runs).
- Inspects every entry in the created `.zip` and fails if any unexpected file or development/credential/database artifact appears.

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
| **Linux** | Code implemented (`/usr/bin/gio open`, `SIGTERM`, `0700` data dir); **unverified natively on Windows hosts**. | Code implemented (`setsid`/process group, `waitid(WNOWAIT)` + `SIGKILL`, `O_DIRECTORY | O_NOFOLLOW` `try_lock`); **unverified natively on Windows hosts**. | `node-pty` & Linux keyring prerequisites documented; **unverified natively on Windows hosts**. |
| **macOS** | Code implemented (`/usr/bin/open`, `~/Library/Application Support`); **unverified natively on Windows hosts**. | Shares Unix process-group & `try_lock` paths; **unverified natively on Windows hosts**. | Code paths present; **unverified natively on Windows hosts**. |

## Release Automation

- CI workflow: [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) validates frontend typecheck, lint, Vitest, web/Electron builds, Cargo workspace tests, Clippy, `embed-ui` tests, and release builds on `ubuntu-latest` and `windows-latest`.
- Local reproducible Windows zip & checksum creation is automated via `scripts/package-release.mjs` (see [Clean-Checkout Release Verification Procedure](clean-checkout-verification.md)); automated signed installers and remote tag publishing are not yet wired into GitHub Actions.
