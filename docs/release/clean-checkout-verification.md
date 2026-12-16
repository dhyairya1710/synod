# Clean-Checkout Release Verification Procedure

Run this procedure before publishing release archives (`synod-v0.1.0-windows-x64.zip`, `SHA256SUMS.txt`, and `@dhyairya1710/synod` tarball) so shipped binaries are built strictly from committed source with zero untracked files or stale executables.

## Prerequisites

- Git
- Node.js (`>= 20`) + `npm`
- Rust toolchain via `rustup` (`cargo` + `rustc` on `PATH` or via `CARGO_HOME`)
- Windows C/C++ linker toolchain:
  - Visual Studio Build Tools ("Desktop development with C++") for MSVC, **or**
  - MinGW-w64 (`gcc.exe` + `ar.exe` on `PATH`) for GNU (`+stable-gnu`).
  - Temporary Zig wrappers (`%TEMP%\synod-tools`) are **disabled by default** and must not be used for final distributed release artifacts.

## Step 1: Clone Clean Working Copy (or CI `windows-latest` Runner)

```powershell
$cleanDir = Join-Path $env:TEMP "synod-release-verify"
if (Test-Path $cleanDir) { Remove-Item -Recurse -Force $cleanDir }
git clone --branch release/v0.1.0-preview https://github.com/dhyairya1710/synod.git $cleanDir
Set-Location $cleanDir
```

## Step 2: Install Exact Dependencies & Run Full Verification

Run from a fresh Windows PowerShell 5.1 session (`powershell.exe -NoProfile`) without manually altering `PATH`:

```powershell
npm ci --ignore-scripts
npm run verify
```

Confirm all checks pass with zero errors:
- `npm run typecheck` (`tsc -b`)
- `npm run lint` (`oxlint`)
- `npm test` (`vitest run`, including `@synod/demo` exclusion checks in `architectureBoundaries.test.ts` and launcher/packaging checks in `buildScripts.test.mjs`)
- `npm run build:web` & `npm run build:electron`
- `cargo test --workspace --manifest-path engine/Cargo.toml`
- `cargo clippy --workspace --all-targets --manifest-path engine/Cargo.toml -- -D warnings`
- `cargo test --manifest-path engine/Cargo.toml -p synod-web --features embed-ui`

## Step 3: Build Release Executable & Package Both Archives

```powershell
npm run build:embedded -- --release
node tests/e2e/embedded-web-smoke.mjs
node scripts/package-release.mjs
```

Verify hashes match across `synod.exe`, the ZIP archive, and the npm tarball:

```powershell
Get-FileHash .\engine\target\release\synod.exe -Algorithm SHA256
Get-FileHash .\release\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
Get-FileHash .\release\dhyairya1710-synod-0.1.0.tgz -Algorithm SHA256
Get-Content .\release\SHA256SUMS.txt
Get-Content .\release\NPM_SHA256SUMS.txt
```

## Step 4: Test Extracted ZIP & Global npm Tarball Outside Repo

1. **ZIP test:** Extract `release\synod-v0.1.0-windows-x64.zip` into an empty folder (`%TEMP%\synod-zip-test`), verify only `synod.exe`, `README.txt`, `LICENSE-MIT`, `LICENSE-APACHE`, and `THIRD_PARTY_NOTICES.txt` exist, run `.\synod.exe ui` with a fresh `%LOCALAPPDATA%` + fresh browser profile, connect a model, stream a reply, restart Synod, reopen the saved conversation, confirm zero demo entry points, and stop with `Ctrl+C`.
2. **npm tarball test:** From a folder outside the repo, install into an isolated global prefix (`npm install -g .\release\dhyairya1710-synod-0.1.0.tgz`), test `synod --help`, `synod.cmd --help`, `synod` (and `Ctrl+C` shutdown + spaces in paths), then verify `npm uninstall -g @dhyairya1710/synod` removes the installation cleanly.

## Step 5: Publish Commands (Owner Authorization Required)

After verifying the draft prerelease assets and npm login status (`npm whoami` as scope owner `@dhyairya1710`):

```powershell
# Publish GitHub prerelease (from draft or release commit)
gh release create v0.1.0-preview .\release\synod-v0.1.0-windows-x64.zip .\release\SHA256SUMS.txt --title "Synod v0.1.0 Developer Preview" --notes-file RELEASE_NOTES.md --prerelease --target <COMMIT_SHA>

# Publish npm package interactively (never store npm tokens in git/scripts)
npm publish --access public .\release\dhyairya1710-synod-0.1.0.tgz
```

Verify the published ZIP URL signed-out (`curl -I` / private browser window) and `npm view @dhyairya1710/synod`.
