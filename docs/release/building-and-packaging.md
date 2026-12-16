# Building and Packaging

Related release documentation:
- [Windows User Guide](windows-user-guide.md)
- [Clean-Checkout Release Verification Procedure](clean-checkout-verification.md)
- [v0.1.0 Release Notes](../../RELEASE_NOTES.md)

## Web Application (`dist/`)

The browser bundle is compiled as a classic IIFE (`dist/synod.js`, `dist/synod.css`, `dist/index.html`, `dist/favicon.svg`) because strict CSP environments forbid cross-module script assumptions. In `--mode browser`, Vite builds [`apps/web/src/main.tsx`](../../apps/web/src/main.tsx) with zero Electron, Node.js, or `@synod/demo` modules (the standalone Orbit demo uses a separate dev entry [`apps/web/src/demo.tsx`](../../apps/web/src/demo.tsx) only under `--mode demo`).

```sh
npm ci --ignore-scripts
npm run build:web
```

## Standalone Embedded Rust Executable

[`engine/crates/synod-web/build.rs`](../../engine/crates/synod-web/build.rs) embeds the four browser artifacts from `SYNOD_WEB_DIST` (defaulting to `../../../dist`) when built with `--features embed-ui`, injecting `<script src="/bootstrap.js"></script>` into `index.html`.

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

## Windows Release Archives (`scripts/package-release.mjs`)

After a clean integrated release build (`npm run build:embedded -- --release`), package both Windows distribution artifacts from the exact same `engine/target/release/synod.exe` executable:

```sh
node scripts/package-release.mjs
```

Produces inside `release/` (not committed to Git):
- `synod-v<version>-windows-x64.zip` containing `synod.exe`, `README.txt`, `LICENSE-MIT`, `LICENSE-APACHE`, and `THIRD_PARTY_NOTICES.txt`
- `SHA256SUMS.txt` containing the lowercase SHA-256 checksum for the ZIP archive
- `dhyairya1710-synod-<version>.tgz` (packed from [`packages/cli/`](../../packages/cli)) bundling the identical `synod.exe` under `vendor/win32-x64/synod.exe`, launcher `bin/synod.cjs`, `README.md`, licenses, and `THIRD_PARTY_NOTICES.txt`
- `NPM_SHA256SUMS.txt` containing the lowercase SHA-256 checksum for the npm tarball

Safety checks built into `package-release.mjs`:
- Refuses to package a stale `synod.exe` whose modification timestamp is older than source files under `apps/web/`, `packages/ui/`, `packages/shared/`, `packages/cli/`, or `engine/crates/` (unless `--allow-stale` is explicitly passed for local dry-runs).
- Inspects every entry in both the `.zip` and `.tgz` archives and fails if any unexpected file or development/credential/database artifact appears.
- Verifies byte-for-byte SHA-256 equality among `engine/target/release/synod.exe`, `synod.exe` inside the ZIP, and `package/vendor/win32-x64/synod.exe` inside the npm tarball.

## Legacy Electron Build (`dist-electron/`)

```sh
npm run build:electron
```

Emits `dist-electron/main.js`, `dist-electron/preload.cjs`, and `dist-electron/renderer/`.

## Platform Compatibility & Release Automation

- CI workflows: [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml) (`ubuntu-latest` + `windows-latest`) and [`.github/workflows/release-windows.yml`](../../.github/workflows/release-windows.yml) (`windows-latest` MSVC build, smoke tests, ZIP + npm tarball packaging, artifact upload).
- Publishing to GitHub Releases and npm (`npm publish --access public ./release/dhyairya1710-synod-0.1.0.tgz`) must be executed explicitly by the repository owner.
