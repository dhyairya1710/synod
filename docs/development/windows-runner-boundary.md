# Windows runner permission boundary

Applies to browser repository tasks in this draft. Ordinary chat uses its own transport. Keep unattended repository work disabled, including when resuming a journal.

| Stage | Enforced by Windows | Remaining trust |
| --- | --- | --- |
| Codex version preflight on Windows | Fresh capability-free AppContainer SID, private single-process job at creation, no network grant, EOF stdin and one output channel. A unique writable directory is the only additional grant. Home, temp and account locations point there. | Windows still exposes OS resources and any files already accessible to AppContainers. The executable path is selected by the developer. A valid version only admits a trusted integration. |
| Online native CLI turns and other version probes | Suspended launch into a kill-on-close job before resume. One active process for Codex, Claude and Antigravity. OpenCode generation allows a second process for the private server. Cancellation and timeout terminate the job. | Native programs run with the developer's identity. They can access files and network destinations outside the task. Use only trusted installations and accounts. |
| Fixed Node check | Independent capability-free AppContainer and job, read/execute on the temporary candidate, one active process, 768 MiB memory limit, no network capability. | The fixed host Node installation is trusted. Node's permission flags add another layer. Repository tests decide what they assert. |
| Approval and review | Synod materializes Git objects into a separate directory and uses a temporary index. | The host enforces project authorization, scoped edits, exact tree and base checks, and a separate create-only branch approval. An index or working directory is never a security boundary for a native executable. |

The host sends the goal and allowed path inventory for discovery, then approved files and bounded check feedback to the assigned agents. The preflight never receives these inputs. A failed offline Codex probe stops the task. No fallback runs the version command with the account token. Each online step is a separate **trusted** launch, with an explicit environment allowlist, redirected standard streams, a new scratch working directory and CLI-specific tool settings. An allowlist of environment variables, a prompt and CLI flags cannot constrain Windows file opens or outbound sockets.

The [Windows AppContainer model](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) permits an offline version probe. The isolated Codex profile cannot see the existing login. The CLI's [provider URL setting](https://developers.openai.com/codex/config-reference/) selects a destination but cannot enforce one. The current login requires a provider connection and account access. A general internet capability, a system loopback exemption or copying credentials into scratch would defeat the intended policy. None of these are enabled. An authenticated, narrowly scoped broker or independently provisioned execution environment is still required for untrusted generation.

## How to check

Run the Windows tests with Node 24 or newer. Set `SYNOD_CODEX_EXE` to the installed native executable to include the opt-in Codex check. No provider generation is needed.

```powershell
cargo test --locked --manifest-path engine/Cargo.toml -p synod-web sandbox:: -- --include-ignored --test-threads=1
cargo test --locked --manifest-path engine/Cargo.toml -p synod-runtime process::tests
```

The fixture runs Node without Node permission flags inside the offline runner container. It writes and reads scratch, checks that stdin is empty, attempts reads and writes against a separate sentinel, and tries a host loopback listener with a successful host-side control. A test timer expiring is a failure. Another fixture holds an open file until cancellation or timeout and checks that scratch can be removed. Runtime tests cover job process limits separately. The optional test runs real Codex version and login status in fresh profiles without retaining account output. These checks establish the tested offline denials only. Job cleanup on process exit is separate from best-effort profile deletion on normal return.

## Antigravity startup regression

The Phase 5 direct harness recorded two version timeouts. The old Synod launcher discarded launch errors, nonzero exits, deadlines and parse failures before the version gate. Its two unknown-version results cannot identify a cause. Preserve the original benchmark and its 12-second control. Repeat the [installed Windows build procedure](phase3-live.md#preparation) on the candidate and run the following from the repository root with Edge, Python Playwright, psutil and the .NET Framework compiler available.

```powershell
Remove-Item Env:SYNOD_LIVE_PREFLIGHT -ErrorAction SilentlyContinue
python tests/e2e/runner-startup.py
```

The controlled fixture uses a disposable native program, a fresh profile, no project grant and no provider. It checks that a slow version can complete after 13 seconds, that an unresponsive process stops and loses its scratch directory, and that invalid or unsupported versions do not reach generation. It also checks UI errors and redaction.

For a paid live readiness probe set `SYNOD_LIVE_PREFLIGHT=agy` in that process and rerun. For a guided task use the existing `phase3-live.py` workflow with `SYNOD_PHASE4_LIVE=agy`, `SYNOD_LIVE_MODEL=gemini-helium-low` and a new `SYNOD_EVIDENCE` path. Repeat for Codex with `codex` and `gpt-6.3-astra`. Use trusted disposable repositories only. These are distinct from controlled regression tests. Keep raw reports local.
