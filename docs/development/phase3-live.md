# Phase 3 Windows live gate

Use an isolated Git fixture and the installed development package. The public preview lacks these APIs. This test makes real provider calls using the current Codex ChatGPT login. It creates local branches only in new temporary repositories. It never checks out or pushes those branches.

## Preparation

1. Use a clean checkout of the candidate on Windows x64 with Git, Edge, Node 24 or newer, a native Codex CLI and Python with Playwright and psutil. Confirm `codex login status`. The harness requires a ChatGPT account login and never reads the credentials file.
2. Record `git rev-parse HEAD`. Build the web assets with `npm.cmd run build` and build the embedded Rust executable with `cargo build --locked --release --manifest-path engine/Cargo.toml -p synod-cli --features embed-ui`. Use the project's configured Windows linker if required.
3. Package and install locally. This replaces the current npm installation. Keep the existing launcher if you need to restore it later.

```powershell
$sha = git rev-parse HEAD
$dir = Join-Path $env:TEMP "synod-phase3/$sha"
node scripts/package-release.mjs --out-dir $dir
node scripts/pack-launcher.mjs --release-dir $dir
$pkg = Get-ChildItem $dir -Filter '*.tgz' | Select-Object -First 1
npm.cmd install -g --no-audit --no-fund --ignore-scripts $pkg.FullName
$env:SYNOD_BIN = Join-Path (npm.cmd root -g) '@dhyairya1710/synod/vendor/win32-x64/synod.exe'
if ((Get-FileHash $env:SYNOD_BIN).Hash -ne (Get-FileHash engine/target/release/synod.exe).Hash) { throw 'stale package' }
Get-FileHash $pkg.FullName, $env:SYNOD_BIN
```

## Controlled run

Clear any live runner variables and run `python tests/e2e/repository-workflows.py`. This exercises the deterministic local fixture, Node tests and Git. Keep its results separate from provider evidence.

## Authenticated runs

Set `SYNOD_CODEX_EXE` to the absolute path of the native codex.exe in your installation. The example uses the npm package. Each invocation launches the installed executable and drives Edge under a private console. Folder access uses an explicit `--workspace` grant for that fixture. The test driver acts as the user and clicks approval buttons only after checking the proposed scope or diff. This is automated approval in a disposable repository.

```powershell
$env:SYNOD_CODEX_EXE = (Get-ChildItem "$(npm.cmd root -g)/@openai/codex" -Filter codex.exe -Recurse | Select-Object -First 1).FullName
$env:SYNOD_PHASE3_LIVE = 'codex'
foreach ($case in 'pinned','workflow','lifecycle','cancel','bad-model','stall') {
  $env:SYNOD_CASE = $case
  $env:SYNOD_EVIDENCE = "test-results/phase3/$sha/$case.json"
  python tests/e2e/phase3-live.py
  if ($LASTEXITCODE) { throw "Failed $case" }
}
```

The main workflow uses no pins. A compatibility test requires two pages of prefetch. The task deliberately defers derived changes until the check fails. It asserts one discovery call, two initial changed files, exactly one repair in the preset, two passing tests, restart with the identical proposal and a new branch with the reviewed tree and original parent. A different model result fails the gate. The script never substitutes a fixture response or fabricates a failed check.

The lifecycle case kills Synod with a live planner, checks for an interrupted task without replay, then exhausts one allowed repair on an incompatible goal. The cancel case stops a running implementation. Two negative cases inject faults into a real executable. The bad model is intentionally unsupported. The stall suspends only the identified child of the test server to exercise the real 180-second deadline. A supervisor termination is distinct from a provider exit. These experiments reproduce symptoms and cannot establish the reason for an earlier run with no retained trace.

Keep the JSON and the review screenshot locally. Reports include the temporary project location, runner version, hashes, timings and filtered TAP lines. Keep personal paths out of public reports. Verify the branch independently in that temporary project with `git log -1 --format="%H %P %T" <branch>`, `git diff --name-only HEAD <branch>` and `git --no-optional-locks status --porcelain`. Inspect the failed tree while it remains available as a loose Git object. Fresh fixtures contain staged, unstaged and untracked work. The harness compares the raw index digest and a digest of each working file before and after. No personal checkout participates in this flow.
