# Phase 5 • Windows context and workflow benchmark

**Draft development evidence only.** Started at [251d6ac](https://github.com/dhyairya1710/synod/commit/251d6ac8799912f39f6fc978ac63aa8faf3f999b). The installed baseline EXE came from 28fadf0. The only intervening changes were documentation. The optimized package was built from [71477c1](https://github.com/dhyairya1710/synod/commit/71477c13815356c1f88867e4bbcc477cd0eef4ba). [b3440c4](https://github.com/dhyairya1710/synod/commit/b3440c42387c83cb1d4636577057766a945821dc) adds only a verifier test adjustment for Windows CI. The [sample file](phase5-samples.json) contains package hashes, approved trees, branch names, provider counts and failed attempts without local paths.

## Results against the roadmap

Each percentage compares Synod with the same runner used directly in that phase. Negative numbers mean less context. Total includes output. Check the 5% chat and 15% Efficient targets against full input and total tokens. Uncached input is a separate cost sensitivity measure.

| Runner | Case | Baseline input | Optimized input | Baseline total | Optimized total | Optimized uncached |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| Codex | Chat | +2.99% | +2.99% | +2.96% | +2.95% | -37.89% |
| Codex | Repair | +0.65% | -27.86% | +0.50% | -27.79% | +39.98% |
| Codex | TypeScript | +0.58% | -28.35% | +0.34% | -28.22% | +3.28% |
| Antigravity | Repair | +0.34% | +0.31% | +0.81% | +0.72% | +0.31% |
| Antigravity | TypeScript | +0.29% | +0.31% | +0.08% | +0.71% | +0.31% |

The measured chat and Efficient medians fall within both token targets. Antigravity chat is **unmeasured**. The project adapter is unavailable for ordinary chat. Four preflight failures keep the reliability gate open. On Codex repair, the shorter role cut input by 27.86% against the concurrent direct control. Median uncached input rose from 11688 to 16361 (39.98%). Direct repair runs reported higher cache hits. The token target alone cannot establish a cost reduction.

### Per-trial medians

| Phase | Runner | Case | Path | Pass / tries | Metered | Calls | Retries | Uncached | Cached | Input | Output | Total | Wall s |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before | Codex | Chat | Direct | 3/3 | 3 | 1 | 0 | 4997 | 3456 | 8453 | 50 | 8503 | 14.2 |
| Before | Codex | Chat | Synod | 3/3 | 3 | 1 | 0 | 8706 | 0 | 8706 | 49 | 8755 | 10.1 |
| After | Codex | Chat | Direct | 3/3 | 3 | 1 | 0 | 8453 | 0 | 8453 | 49 | 8502 | 14.7 |
| After | Codex | Chat | Synod | 3/3 | 3 | 1 | 0 | 5250 | 3456 | 8706 | 47 | 8753 | 15.6 |
| Before | Codex | Repair | Direct | 3/3 | 3 | 3 | 1 | 15782 | 20736 | 36542 | 200 | 36742 | 49.5 |
| Before | Codex | Repair | Synod | 3/3 | 3 | 3 | 1 | 16044 | 20736 | 36780 | 146 | 36926 | 34.4 |
| After | Codex | Repair | Direct | 3/3 | 3 | 3 | 1 | 11688 | 24832 | 36520 | 188 | 36708 | 76.9 |
| After | Codex | Repair | Synod | 3/3 | 3 | 3 | 1 | 16361 | 9984 | 26345 | 161 | 26506 | 63.2 |
| Before | Codex | TypeScript | Direct | 3/3 | 3 | 2 | 0 | 10286 | 13824 | 24110 | 283 | 24392 | 49.8 |
| Before | Codex | TypeScript | Synod | 3/3 | 3 | 2 | 0 | 10425 | 13824 | 24249 | 227 | 24476 | 48.5 |
| After | Codex | TypeScript | Direct | 3/3 | 3 | 2 | 0 | 10288 | 13824 | 24120 | 288 | 24408 | 58.7 |
| After | Codex | TypeScript | Synod | 3/3 | 3 | 2 | 0 | 10625 | 6656 | 17283 | 237 | 17520 | 52.8 |
| Before | Antigravity | Repair | Direct | 3/3 | 3 | 3 | 1 | 88485 | 0 | 88485 | 668 | 89153 | 79.1 |
| Before | Antigravity | Repair | Synod | 3/3 | 3 | 3 | 1 | 88790 | 0 | 88790 | 1083 | 89873 | 77.0 |
| After | Antigravity | Repair | Direct | 3/3 | 3 | 3 | 1 | 88506 | 0 | 88506 | 724 | 89202 | 110.4 |
| After | Antigravity | Repair | Synod | 3/4 | 3 | 3 | 1 | 88779 | 0 | 88779 | 1029 | 89848 | 89.7 |
| Before | Antigravity | TypeScript | Direct | 3/4 | 3 | 2 | 0 | 58701 | 0 | 58701 | 1194 | 59895 | 58.0 |
| Before | Antigravity | TypeScript | Synod | 3/4 | 3 | 2 | 0 | 58874 | 0 | 58874 | 1076 | 59943 | 55.9 |
| After | Antigravity | TypeScript | Direct | 3/4 | 3 | 2 | 0 | 58707 | 0 | 58707 | 971 | 59678 | 62.8 |
| After | Antigravity | TypeScript | Synod | 3/3 | 3 | 2 | 0 | 58890 | 0 | 58890 | 1184 | 60104 | 78.9 |

**Completion.** 60 of 64 comparison attempts passed. These include 12 exact chat answers and 48 separately approved local branches. The repair fixtures produced the expected failing tree and then the reviewed passing tree. All successful TypeScript candidates passed four Node tests. An additional [offline strict TypeScript check](../../tests/e2e/phase5-types.mjs) used TypeScript 6.0.3 on 24 reviewed samples and returned 0 diagnostics. This supplemental review ran outside task approval, using the compiler API with no emit and an in-memory source allowlist.

**Failure accounting.** All 4 comparison failures were in Antigravity preflight. 2 direct version queries timed out. The other 2 Synod attempts reported an unknown version. No usage was returned for these failures. One extra run per affected arm supplied the third completed measurement. The failed attempts remain in the denominators and wall times. IDs identify execution attempts. Replacements are marked in the data.

**Calibration outside the matched comparison.** There were 9 additional attempts, 2 successful and 7 unsuccessful. Two direct Windows job setup errors occurred before generation. A direct parser rejected a Codex metadata item. One TypeScript run lacked the module manifest. The first chat meter stalled during initialization and was stopped. Two chat profiles were correctly rejected because they were inside the working directory. Two direct chat calibration calls returned the exact answer. These cases use different fixtures or incomplete instrumentation. They are listed as `cohort: false`. Counting them gives 62 successes and 11 failures across 73 attempts.

The uncached comparisons varied considerably. Baseline Codex chat used about 74% more uncached input than its direct control. The repeat used 37.89% less even though the chat code was unchanged. Cache state was not forced or reset. The planned order alternated between direct and Synod. Preflight replacements ran after the affected attempts. Each runner kept the same model and benchmark fixture across phases.

## Where the input came from

Before editing production code, I compared the original host prompt estimates with live native controls. On the first repair, Synod estimated 1,732 tokens across its three prompts. Codex reported 36,779 input tokens. The same CLI called directly reported 36,518. Antigravity reported 88,790 through Synod versus 88,491 directly. Even a short direct planning request reported 11,963 input tokens for Codex and 29,226 for Antigravity. These measurements locate most input in the runner/provider path. They cannot partition private instructions, tool definitions, provider formatting or cache handling.

Synod adds a role, an untrusted-input warning, format requirements, approved scope, a plan and bounded failure feedback. Efficient uses separate planning, implementation and repair calls. A new CLI process on each call pays the native context cost again. Chat is different. Codex chat uses one app-server turn and Synod adds its conversation policy. The three first-turn chat pairs had exactly 253 extra input tokens each.

**Single optimization.** The [Codex task adapter](../../engine/crates/synod-web/src/workflows/repository/agents.rs) now writes a constant text-only role to its private temporary directory and supplies the documented [model_instructions_file](https://developers.openai.com/codex/config-reference/) option. It replaces generic interactive coding guidance for this invocation. No user profile or model choice changes. The existing role messages, file scope, tool restrictions, approvals, context limits, retries and verification gates stay in place. Antigravity and chat were repeated as unchanged controls.

**Independent isolation correction.** A TypeScript preflight without a package manifest exposed ancestor lookup by Node. The sandbox denied access. The old host treated the TAP failure as a reason to request a source repair, including the diagnostic's profile path. Synod now stops on that specific package-read denial with local setup guidance. The comparable TypeScript fixture includes its own module boundary in both phases. No sandbox permission was relaxed.

A Windows regression test asserts outside reads, writes, candidate mutation and child process creation are denied. A separate connection attempt inside the same test targets a live host loopback listener. An ordinary host connection must succeed first, and the sandbox must not reach the listener. On the development PC the connection failed with an access error. A Windows CI host returned an OS connect timeout. The test checks the syscall, address and port for that case and rejects a harness timeout. This covers the verifier. It does not demonstrate denial of all outbound traffic.

## What the comparison measures

Windows x64 on one machine, installed Synod 0.1.1 development EXE, headless Edge, Git and Node 26.15.0. Explicit native paths pinned Codex 0.177.4 with `gpt-6.3-astra` and Antigravity 1.6.1 with `gemini-helium-low`. A different Codex alpha on PATH was excluded. Both used existing accounts. This sampled live output, with no simulated generations.

### Efficient

The [driver](../../tests/e2e/phase5.py) creates an independent Git repository for every trial. The committed trees, goal, host approval conditions, paths, checks, mode, context settings and two-repair ceiling are shared. No files are pinned. A synthetic staged file, a conflicting working copy and an untracked file test preservation of the checkout and index. Approval is automated for synthetic data only. The driver approves an exact path set before any candidate exists, then checks the reviewed revision, passing TAP report, changed paths, Git parent and branch tree before accepting the result.

The Synod arm selects the native adapter in Guided / Efficient. In the direct arm a [test harness](../../tests/e2e/phase5_direct.py) takes the same inventory, approved files and test output and writes a minimal CLI prompt. It invokes the installed CLI directly in a fresh directory with the same model, sandbox and tool flags. A single-purpose authenticated loopback endpoint hands the response back to the same Synod Git and AppContainer verifier. The direct CLI does not receive the Synod role instructions. The direct control measures a developer making equivalent restricted headless calls. It does not measure the cost or latency of an unrestricted IDE session or a single chat request with no plan or verification.

Both arms require a separate branch approval. The driver observes task status every 200 ms. Time spans the first task request through accepted publication or failure, including version checks, model calls, evaluation and Git operations. The direct control includes the loopback bridge and a Python worker. The two arms share the Git and verification infrastructure, so wall time is end to end for a gated workflow. It cannot establish standalone CLI startup performance. Native task calls have a 180-second deadline. The control uses a 114-second generation deadline to fit the 120-second local provider limit. Version checks have a 12-second deadline. No credit is given for a failed check, skipped required repair or a branch with the wrong tree. The table's request count is host turn attempts, including version preflight failures. Internal provider retries and requests are opaque. Retry counts are additional implementation attempts after the first edit.

- **Repair** repeats the Phase 3 reading-list task. Two JSON defaults must change. The first Node check must fail because prefetch is 20 instead of 48. Only its owning preset can change on repair. Both tests must then pass.
- **TypeScript** fixes validation and form encoding in a small paginated client. The parser preserves a fallback for invalid limits. The query builder must encode opaque cursors and omit empty ones. Node runs four independent tests against the TypeScript sources with built-in type stripping. This does not establish TypeScript compiler or package-manager support.

### Chat

[The chat driver](../../tests/e2e/phase5_chat.py) asks the same single-turn TypeScript query-string question in new conversations. It checks the exact answer. The control calls the native [Codex app server](https://developers.openai.com/codex/app-server/) in an ephemeral read-only thread with minimal text-only safety instructions. The installed app uses its ordinary authenticated chat transport and system message. Both use the same temporary [stdio meter](../../tests/e2e/phase5-meter.cs). It forwards RPC traffic to the pinned CLI and retains only three numeric fields from `thread/tokenUsage/updated`. It is never installed on PATH or in the app. Timings include app-server startup. Chat has no repository grant. Antigravity has no equivalent Synod chat path. Claude, OpenCode and local chat are outside this comparison.

### Accounting

The primary input comparison is `100 × (median Synod input / median direct input − 1)`. The same formula is applied to per-run input plus output to expose output trade-offs. The 5% chat and 15% Efficient thresholds are evaluated on both. Cache hits are part of reported input. Subtract cached tokens once per trial before taking the uncached median. A median of sums need not equal the sum of medians. The CLI adapters report output using the providers' output field. Separate thinking fields are not added again. None of these measurements are a bill or a hard cost cap.

CLI turn usage and Codex chat RPC usage supply the counts. The host's separate prompt estimates approximate UTF-8 bytes divided by three. They omit provider instructions and tool schemas and never fill missing provider counts. Token medians require a full meter for every call in that trial. Latency, retries and completion include failed cohort attempts. Preflight and fixture mistakes are listed separately with their own outcomes and retained in the data. Other activity on this memory-constrained PC, overlapping provider runs, compilation during part of the baseline and varying cache hits limit latency and cost conclusions. Treat three observations as a smoke benchmark.


## Release blockers

- **Agent isolation remains open.** The Windows verifier uses a capability-free [AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation). Native provider binaries still execute under the developer's identity. Scratch directories, explicit stdin, tool restrictions and [Windows job limits](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) bound the normal path and process lifetime. They cannot enforce a filesystem or network allowlist for an arbitrary provider executable. A credential and network broker or a separately provisioned execution environment still needs a live authenticated test. Keep unattended changes disabled.
- **Accounts.** The configured Claude route is a gateway. A separate direct Anthropic profile was absent. OpenCode reported no authenticated integrations. Neither hosted comparison has been verified. Use [Claude authentication](https://code.claude.com/docs/en/cli-reference) in a separate `CLAUDE_CONFIG_DIR` and [OpenCode provider login](https://opencode.ai/docs/cli/) if hosted access is required. Do not publish credentials or raw account output.
- **Coverage.** This is a small settings task and a typed pagination bug. Large multi-package projects, Python and Rust project checks, long conversations, additional models, other systems and provider-side retries remain unmeasured. A Rust build of Synod itself is separate from verifying changes to a Rust project. Keep Python and Cargo project checks unavailable until they have an enforceable execution boundary.
- **Reliability and cost.** Preflight checks failed under load. A failed version probe can surface as `agent_version` with an unknown version. That is insufficient evidence of a version mismatch. The experiment observed no reduction in Antigravity's large native input prefix. Test cache sensitivity across sessions and more tasks before claiming savings. The public preview is unchanged.


## Repeat on Windows

Use Git, Edge, Node 26.15.0, Python 3 with Playwright, psutil and pywin32, .NET Framework's C# compiler, signed-in native Codex 0.177.4 and Antigravity 1.6.1. Run from the repository root in PowerShell. Billing and quota apply. Follow the [development packaging procedure](phase3-live.md#preparation). Build each revision once and wait for compilation to finish before measuring. The baseline uses 251d6ac, with the harness from this PR. Test the same binary in both arms of a phase. Use the following commands with the native CLI paths and a fresh output folder for each phase. The driver refuses to overwrite an individual task result.

```powershell
$env:SYNOD_BIN = (Resolve-Path "$(npm.cmd root -g)/@dhyairya1710/synod/vendor/win32-x64/synod.exe").Path
$env:SYNOD_CODEX_EXE = (Get-ChildItem "$(npm.cmd root -g)/@openai/codex" -Recurse -Filter codex.exe |
    Where-Object FullName -like '*x86_64*' | Select-Object -First 1).FullName
$env:SYNOD_AGY_EXE = (Get-Command agy.exe).Source
& $env:SYNOD_CODEX_EXE --version
& $env:SYNOD_AGY_EXE --version
$env:SYNOD_BENCH_DIR = Join-Path $env:TEMP 'synod-measurements'
$env:SYNOD_ROUND = 'baseline'
$env:SYNOD_BENCH_LIVE = 'yes'
foreach ($runner in 'codex', 'agy') {
    foreach ($i in 1..3) {
        foreach ($case in 'repair', 'typescript') {
            $arms = if (($i % 2 -eq 1) -eq ($case -eq 'repair')) { 'synod','direct' } else { 'direct','synod' }
            foreach ($arm in $arms) {
                $env:SYNOD_SAMPLE = "$runner-$case-$arm-$i"
                python tests/e2e/phase5.py
                if ($LASTEXITCODE) { throw "Review $env:SYNOD_SAMPLE" }
            }
        }
    }
}
python tests/e2e/phase5_chat.py
Remove-Item Env:SYNOD_BENCH_LIVE
```

For the extra type check, run `node tests/e2e/phase5-types.mjs "$env:SYNOD_BENCH_DIR/baseline" "$env:SYNOD_BENCH_DIR/after"` before clearing temporary repositories. Adjust the folder names if needed.

Coding run records include paths to synthetic test repositories on the host. Keep the raw outputs local. Review failures even if the script successfully recorded them. For the next package change `SYNOD_ROUND` and opt in again. Do not compare fixture variants or count a missing usage record as a zero-token generation. Recompute the published table from the redacted [sample records](phase5-samples.json) with `python tests/e2e/phase5_report.py docs/development/phase5-samples.json`.
