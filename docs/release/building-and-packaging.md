# Windows preview build

The Windows release job runs on a fresh GitHub-hosted Windows runner for pushes to `release/**`. It can also be dispatched when the workflow exists on the default branch. It creates Actions artifacts only. It does not tag, publish or install globally.

## Build from source

Use Windows x64, Node.js 24, Git, stable Rust with Clippy, the MSVC C++ build tools and Windows SDK. Run from the project root in PowerShell. For the MSI, extract [WiX 3.14.1 binaries](https://github.com/wixtoolset/wix3/releases/tag/wix3141rtm) into a build directory after comparing the ZIP hash against the pinned value in the [workflow](../../.github/workflows/release-windows.yml). The root npm project is private. The lockfiles pin the sources used for the dependency notices.

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run verify
npm.cmd run build:embedded -- --release
node tests/e2e/embedded-web-smoke.mjs
# Windows with Microsoft Edge and Python 3.12
python -m pip install playwright==1.66.0
$env:SYNOD_BIN = (Resolve-Path .\engine\target\release\synod.exe).Path
$env:SYNOD_SCREENSHOTS = Join-Path $env:TEMP 'synod-workflow-captures'
python tests/e2e/repository-workflows.py
node scripts/package-release.mjs
node scripts/pack-launcher.mjs --release-dir release
node scripts/pack-installer.mjs --release-dir release --wix-bin C:\Tools\wix314
```

Stop on a nonzero exit. Verification includes TypeScript, lint, frontend tests and builds, Rust workspace tests, Clippy with warnings denied and embedded web tests. The Electron build checks compatibility only. Windows hosts lacking the MSVC tools may opt into a locally prepared GNU/Zig setup with `--use-temp-zig` on the build and verification scripts. That result must be distinguished from the MSVC CI artifact.

## Inspect and test

The ZIP script rejects stale inputs and checks archive entries and the SHA-256 of the embedded executable. Both packers read the verified ZIP and stage the x64 executable and license files outside the checkout. The MSI is per-user only. ICE91 describes that scope. Use the tarball in `release`. The template alone lacks the executable.

```powershell
Get-FileHash .\release\*.zip, .\release\*.msi, .\release\*.tgz, .\engine\target\release\synod.exe
Get-Content .\release\SHA256SUMS.txt, .\release\NPM_SHA256SUMS.txt, .\release\MSI_SHA256SUMS.txt
tar -tf .\release\synod-v0.1.1-windows-x64.zip
tar -tf .\release\dhyairya1710-synod-0.1.1.tgz
```

Test the actual artifacts on Windows before making release claims. Follow [clean verification](clean-checkout-verification.md). Preserve the source commit, Actions run URL, exact checksums and fresh-profile results together. Never publish a candidate that was changed after testing.
