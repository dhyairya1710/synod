# Windows runner permission boundary

Applies to browser repository tasks in this draft. Ordinary chat uses its own transport. Keep unattended repository work disabled, including when resuming a journal.

| Stage | Enforced by Windows | Remaining trust |
| --- | --- | --- |
| Codex version preflight on Windows | Fresh capability-free AppContainer SID, private single-process job at creation, no network grant, EOF stdin and one output channel. A unique writable directory is the only additional grant. Home, temp and account locations point there. | Windows still exposes OS resources and any files already accessible to AppContainers. The executable path is selected by the developer. A valid version only admits a trusted integration. |
| Restricted Codex API | One new capability-free AppContainer identity per turn, one single-process job per child. A Node relay and Codex share only that identity, a scratch directory and local loopback. | Synod holds the separate API key and constructs a single approved Responses request. See below for limits. |
| Trusted native CLI turns and other version probes | Suspended launch into a kill-on-close job before resume. One active process for Codex, Claude and Antigravity. OpenCode generation allows a second process for the private server. Cancellation and timeout terminate the job. | Native programs run with the developer's identity. They can access files and network destinations outside the task. Use only trusted installations and accounts. |
| Fixed Node check | Independent capability-free AppContainer and job, read/execute on the temporary candidate, one active process, 768 MiB memory limit, no network capability. | The fixed host Node installation is trusted. Node's permission flags add another layer. Repository tests decide what they assert. |
| Approval and review | Synod materializes Git objects into a separate directory and uses a temporary index. | The host enforces project authorization, scoped edits, exact tree and base checks, and a separate create-only branch approval. An index or working directory is never a security boundary for a native executable. |

The host sends the goal and allowed path inventory for discovery, then approved files and bounded check feedback to the assigned agents. The preflight never receives these inputs. A failed offline Codex probe stops the task. No fallback runs the version command with the account token. Each ordinary installed CLI step is a separate **trusted** launch, with an explicit environment allowlist, redirected standard streams, a new scratch working directory and CLI-specific tool settings. An allowlist of environment variables, a prompt and CLI flags cannot constrain Windows file opens or outbound sockets.

The [Windows AppContainer model](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation) permits an offline version probe. The isolated Codex profile cannot see the existing login. The CLI's [provider URL setting](https://developers.openai.com/codex/config-reference/) selects a destination but cannot enforce one. The current login requires a provider connection and account access. A general internet capability, a system loopback exemption or copying credentials into scratch would defeat the intended policy. None of these are enabled. The restricted selection below uses a host broker. Choosing ordinary Codex still explicitly selects the trusted integration.

## Restricted Codex API (experimental)

**Authentication.** [Codex stores a ChatGPT login in its home directory or credential store](https://developers.openai.com/codex/auth). The isolated version and login probe cannot use the Windows account's session. Synod never extracts, copies or shares the Codex token. [Sign in with ChatGPT for an open-source client](https://developers.openai.com/siwc/token-sharing-open-source) would require separate registration, consent and token handling. This implementation uses a **separate, billable OpenAI Platform API key** and [gpt-5.3-codex](https://developers.openai.com/api/docs/models/gpt-5.3-codex). It follows the [Responses proxy pattern](https://github.com/openai/codex/blob/main/codex-rs/responses-api-proxy/README.md), with a host-built request instead of forwarding arbitrary HTTP.

| Approach | Credentials | Files and network | Cancellation and cleanup |
| --- | --- | --- | --- |
| Selected Windows broker | A dedicated Generic Credential in the user's Windows vault. Only the Synod host reads it for a restricted call. | The CLI and relay run inside one fresh [AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/appcontainer-isolation). No capability or loopback exemption. No grant to the checkout, profile or secrets. The only added ACL is modify on scratch. The host alone calls the fixed OpenAI endpoint. | Drop the pending HTTP request, close the two private kill-on-close jobs, wait for exit, remove scratch and attempt to delete the profile. |
| Separately managed VM | Provision independent VM identity or a scoped API key at its gateway, never the developer's login directory. | Mount only approved input, use ephemeral private storage and deny all egress except an authenticated provider gateway at the virtual switch or firewall. | Cancel at the guest supervisor and destroy the per-task VM and disks. Requires image, gateway and hypervisor provisioning, which this release does not perform. |

**Sequence.** Select Open project → New task → Coding agent → Codex · Restricted API with Guided and Efficient. Synod rejects mixed roles, other models and unchecked modes even on resume. The ordinary Codex option and the other native runners remain trusted. Single-file workflows and chat keep their original behavior. Unattended execution stays disabled.

1. Windows admits the offline native version check. The restricted path pins Codex CLI 0.177.4. Use a trusted Node 24+ installation. Before reading the separate API credential, Synod requires an explicitly signed-out login check in a fresh AppContainer. A successful version check alone is insufficient. If Windows denies [canonicalizing the isolated home](https://github.com/microsoft/mxc/issues/694), Synod reports the host as unavailable. Do not weaken system ACLs or grant the CLI access to the developer profile. The Windows CI job summary distinguishes that specific OS refusal from a completed controlled workflow. Either result still requires the independent access tests. A green package job alone does not establish native runner support.
2. Synod starts a one-use Node HTTP relay and Codex as separate job members under the same new AppContainer SID. Each job permits one process with a 768 MiB limit. No host proxy, PATH, chat key or Codex home is inherited. Codex receives the approved input on stdin. The relay accepts one POST at a random local path for the selected model and exact final user text. The CLI uses the [custom Responses provider](https://developers.openai.com/codex/config-reference/) with retries and WebSockets disabled.
3. The host reads only a port and request signal on the relay pipe. Even a compromised relay cannot select the upstream URL, headers, prompt, model or tools. The host rebuilds the request from its own approved text, with no tools, storage disabled and a 4096-token output cap. The only production destination is HTTPS POST to api.openai.com/v1/responses. Redirects, ambient proxies and automatic retries are disabled. No credential goes to a child, browser, journal or diagnostic. Only a completed text message and usage return to the relay. Synod rejects mismatched CLI output.
4. A failed launch, failed transport or missing key blocks the task. The runner never retries as trusted Codex. Cancellation stops local work. Provider processing or billing that already began cannot be recalled. The normal plan and exact-revision branch approvals remain separate.

**Boundary limits.** Windows system resources and files already readable by AppContainers can remain accessible. This is not a virtual machine. Other software running with the developer's identity is outside the threat model. The Windows host, native binaries, TLS trust store and OS remain trusted. The account's network route and DNS are host responsibilities. There is no global firewall modification or [machine loopback exemption](https://learn.microsoft.com/en-us/windows/apps/develop/communication/interprocess-communication).

**Validation.** The Windows test job pins the native npm package by SHA-512 and the executable by SHA-256. The Rust test binary has a synthetic local Responses service with a dummy bearer and cannot read the production credential. The release binary has no test endpoint override. The fixture checks permitted scratch and stdin, denied sentinel reads/writes, a denied outside listener with a working host control, rejected requests, timeout, cancellation and deletion. The three-turn test uses real Codex with controlled model output and a real Node failure. It reopens the journal and checks stale and exact publication. A fixture pass cannot establish real provider authentication.

Run the tests below. To repeat the live gate, provision a Generic Credential in Windows Credential Manager with address `Synod/OpenAI`, username `synod` and the API key as its password. Keep the key out of shell history. Confirm the key can use Responses and the selected model. Use the [live harness prerequisites](phase3-live.md#preparation), a disposable repository and a freshly packaged binary. The harness approves only its synthetic test plan and matching local branch.

```powershell
$env:SYNOD_PHASE4_LIVE = 'codex-api'
$env:SYNOD_LIVE_MODEL = 'gpt-5.3-codex'
$env:SYNOD_CASE = 'workflow'
$env:SYNOD_EVIDENCE = Join-Path $env:TEMP 'synod-restricted-codex.json'
python tests/e2e/phase3-live.py
```

Exit 3 records a blocked provider run. A blocked run is not a live pass.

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
