# Clean-Checkout Release Verification Procedure

Run this procedure before creating final GitHub release archives (`synod-v0.1.0-windows-x64.zip` and `SHA256SUMS.txt`) so the shipped executable is guaranteed to come strictly from committed source with zero untracked files or stale binaries.

## Prerequisites

- Git
- Node.js (`>= 20`) + `npm`
- Rust toolchain via `rustup` (`cargo` + `rustc` on `PATH` or via `CARGO_HOME`)
- Windows C/C++ linker toolchain:
  - Visual Studio Build Tools ("Desktop development with C++") for MSVC, **or**
  - MinGW-w64 (`gcc.exe` + `ar.exe` on `PATH`) for GNU (`+stable-gnu`).
  - Temporary Zig wrappers (`%TEMP%\synod-tools`) are **disabled by default** and must not be used for final distributed release artifacts.

## Step 1: Clone Clean Working Copy

From a temporary directory outside your active development repo:

```powershell
$cleanDir = Join-Path $env:TEMP "synod-release-verify"
if (Test-Path $cleanDir) { Remove-Item -Recurse -Force $cleanDir }
git clone --branch master https://github.com/dhyairya1710/synod.git $cleanDir
Set-Location $cleanDir
```

Or test your exact local `HEAD` commit before pushing:

```powershell
git clone --local C:\Users\dhyai\OneDrive\Desktop\synod $cleanDir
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
- `npm test` (`vitest run`)
- `npm run build:web` & `npm run build:electron`
- `cargo test --workspace --manifest-path engine/Cargo.toml`
- `cargo clippy --workspace --all-targets --manifest-path engine/Cargo.toml -- -D warnings`
- `cargo test --manifest-path engine/Cargo.toml -p synod-web --features embed-ui`

## Step 3: Build Release Executable & Embedded Smoke Check

```powershell
npm run build:embedded -- --release
node tests/e2e/embedded-web-smoke.mjs
```

Confirm `engine\target\release\synod.exe` was freshly compiled after `npm run build:web`.

## Step 4: Package & Verify Release Archive

```powershell
node scripts/package-release.mjs
```

Verify the generated archive and checksums in `release\`:

```powershell
Get-FileHash .\release\synod-v0.1.0-windows-x64.zip -Algorithm SHA256
Get-Content .\release\SHA256SUMS.txt
```

## Step 5: Isolated End-User Extraction Test (No Dev Environment)

1. Extract `release\synod-v0.1.0-windows-x64.zip` into a clean empty folder (for example, `Join-Path $env:TEMP "synod-user-test"`).
2. Confirm the folder contains **only**:
   - `synod.exe`
   - `README.txt`
   - `LICENSE-MIT`
   - `LICENSE-APACHE`
   - `THIRD_PARTY_NOTICES.txt`
3. Verify `synod.exe` runs with a minimal `PATH` (no Node.js, Rust, or repo checkout needed):

```powershell
Set-Location (Join-Path $env:TEMP "synod-user-test")
.\synod.exe --help
.\synod.exe ui --no-open
```

4. Open the printed URL in a browser, verify chat UI rendering and health/session behavior, then stop cleanly with `Ctrl+C`.

## Step 6: Cleanup Temporary Directories

```powershell
Set-Location $HOME
Remove-Item -Recurse -Force (Join-Path $env:TEMP "synod-release-verify")
Remove-Item -Recurse -Force (Join-Path $env:TEMP "synod-user-test")
```
