# Local web runtime v1

Phase 04A provides a loopback transport and authenticated metadata. Phase 04B connects the [React runtime](frontend-runtime-v1.md#browser-session-lifecycle) to those read-only APIs. The desktop [conversation host](conversation-v1.md), Boss and [Rust execution runtime](rust-runtime-v1.md) retain their existing owners. Phase 04C adds [authenticated native conversations](conversation-http-v1.md) through the server-owned helper. Phase 04D connects the browser composer and native history. ASTRA-013 adds [authorized project inspection and reviewed single-file workflows](workflow-http-v1.md). The development build adds a Windows folder picker and [repository tasks](repository-tasks.md). The terminal remains unavailable.

## Launch and lifecycle

Run `synod ui` for conversations or pass `--workspace <directory>` to authorize one project. The CLI also accepts `--port 0` (the default), an explicit port through 65535, and `--no-open`. There is no host flag. UI startup ignores the global `--db`. An explicit project argument or an approved native selection opens the private workflow journal. The current working directory grants no project access.

1. [Bind](../../engine/crates/synod-web/src/server.rs) only to IPv4 `127.0.0.1`. Derive the exact authority from the bound socket. An occupied port fails before browser launch. Retry with `--port 0`.
2. Generate two independent 32-byte values using OS randomness. Failure aborts startup. Print only the public origin and stop hint on stdout.
3. Run Axum on a current-thread Tokio runtime. Hyper HTTP/1 handles at most 64 active connection tasks. Each connection carries one request, with 48 headers, a 16 KiB parser buffer, a five-second header deadline and a 15-second default lifetime. Authenticated conversation and workflow streams extend the connection by up to 135 seconds. Documented JSON operations accept bounded bodies. The OS backlog supplies backpressure.
4. Unless `--no-open` is set, request a browser through Windows URL association, macOS `/usr/bin/open` or Unix `/usr/bin/gio open`. No command interpreter is launched. A ten-second launcher timeout or reported failure enables the same manual fallback as `--no-open`. A successful OS handoff cannot confirm that a tab loaded.
5. Ctrl+C, Unix SIGTERM or Windows Ctrl+Break stops acceptance. Workflow and conversation shutdown each have five seconds for cancellation and persistence. Active connections then have two seconds to finish before cancellation. Runtime shutdown allows one more second for blocking work. Closing a tab does not stop the process.

## Browser bootstrap and session

The launch link has the form `http://127.0.0.1:<port>/#bootstrap=<ticket>`. Only the single-use 256-bit ticket appears in the [URL fragment](https://developer.mozilla.org/en-US/docs/Web/URI/Reference/Fragment). The browser omits it from the HTTP request. Never paste a link into logs, issue reports or a shared terminal.

For manual launch copy the private link from the initiating terminal's stderr into a browser within **120 seconds**. The CLI withholds the ticket when stderr is redirected. If that happens, stop the process and run `synod ui --no-open` with stderr connected directly to a private terminal. Terminal scrollback, recordings, browser extensions, URL handlers, crash reports or local process inspection may expose the short-lived ticket. Treat it as sensitive until consumed or expired.

The [bootstrap script](../../engine/crates/synod-web/src/bootstrap.js) runs in the document head before the renderer. It consumes the fragment, immediately calls `history.replaceState` to remove it, and makes a bodyless same-origin POST to `/api/v1/bootstrap` with `Authorization: Bootstrap <ticket>`. The exact Origin header is mandatory. Invalid tickets cannot consume the real ticket. Only one concurrent exchange can succeed.

The document defaults to `no-referrer`. The helper explicitly uses `same-origin` for both fetch mode and referrer policy, with redirects disabled. This keeps the POST's [Origin header](https://fetch.spec.whatwg.org/#append-a-request-origin-header) intact. The referrer can contain only the scrubbed local page URL.

Success returns JSON `{"version":1,"token":"<bearer>"}`. The independent 256-bit bearer remains in a JavaScript closure. No cookies, local storage, session storage, query parameters, path credentials or application request logs are used. Metadata requests use `Authorization: Bearer <bearer>`. Both values are 64 lowercase hexadecimal characters. Restart rotates both. The bearer expires eight hours after server startup. A page reload, lost exchange, expired session or failed browser handoff requires restarting the server for a fresh ticket. The public origin alone cannot restore a session.

## API v1

| Request | Successful response |
| --- | --- |
| `POST /api/v1/bootstrap` | Single-use exchange described above |
| `GET /api/v1/health` | `{"version":1,"status":"ok"}` |
| `GET /api/v1/session` | `{"version":1,"authenticated":true}` |
| `GET /api/v1/capabilities` | Version 1, boolean `embeddedFrontend`, true values for `conversation` and `streaming`, a `provider` object, and `terminal: false`. `workflows` and `workspaceInspection` reflect the project grant. `fileModification` also requires Windows. |
| `/api/v1/workspace` and `/api/v1/workflows` and children | [Authorized project, workflow, review and verification operations](workflow-http-v1.md) |
| `/api/v1/conversations` and children | [Conversation CRUD, SSE submission and stop](conversation-http-v1.md#request-and-response-shapes) |
| POST `/api/v1/preferences/chat-model/check` | [Host-side metadata check](conversation-http-v1.md#model-connection-check) without generating a message |
| GET and PUT `/api/v1/preferences/chat-model` | [Non-secret model selection](conversation-http-v1.md#model-preference) across listener ports |

HEAD on a GET endpoint uses the same authorization. Unknown API paths require authentication too. The API never falls back to index HTML. Query strings are rejected. The bootstrap and metadata endpoints remain bodyless. All conversation mutations require the exact Origin and bearer.

Application errors use `{"error":{"code":"unauthorized"}}` with a fixed public code. No input value, project path or credential is echoed.

| Status | Code |
| --- | --- |
| 400 | `invalid_host`, `unexpected_query` |
| 401 | `unauthorized` for missing, duplicate, invalid, consumed or expired credentials |
| 403 | `invalid_origin` |
| 404 | `unknown_api` or `asset_not_found` |
| 405 | `method_not_allowed` |
| 413 | `body_not_allowed` |

Malformed HTTP, exceeded parser limits or deadlines can cause a transport-level response or connection close before routing.

## Security boundary

The threat model includes hostile sites targeting loopback, DNS rebinding, cross-origin embedding, stale links and accidental disclosure through redirects, diagnostics and caches. The [guard](../../engine/crates/synod-web/src/http.rs) requires one literal Host matching the bound address and port, rejects absolute request targets and checks every supplied Origin against the exact listener origin. Same-origin [GET and HEAD can omit Origin](https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Origin). They still require the bearer for API access. Requests with duplicate authorization headers fail. There is no CORS grant. The bootstrap POST authenticates with its own ticket. No cross-origin preflight is authorized.

The public entry document and scripts carry no credentials. Responses disable caching, MIME sniffing, referrers and framing. The content policy permits same-origin scripts and connections, local or data images and fonts, and the existing renderer's inline styling. Popups and cross-origin resource inclusion are restricted. Only the explicitly authorized, bounded workspace and review operations can inspect or modify a project. There is no proxy.

Loopback HTTP relies on the local machine and a trusted build. A malicious local process, compromised browser, hostile same-origin script, installed service worker on a reused origin or machine administrator is outside the protection offered here. Headers can be forged by native programs. Never treat an origin or port as sufficient authority. This is local HTTP. There is no remote deployment or arbitrary code sandbox. Project authority comes from the CLI root. The authenticated session must authorize the exact saved proposal before writing.

## Development and release builds

From the repository root with the Rust toolchain and native build prerequisites installed, run any one development command.

```sh
cargo run --manifest-path engine/Cargo.toml -p synod-cli -- ui
cargo run --manifest-path engine/Cargo.toml -p synod-cli -- ui --no-open
cargo run --manifest-path engine/Cargo.toml -p synod-cli -- ui --port 0
```

Default Cargo builds ignore frontend artifacts. They serve a small status page and the bootstrap script. To build a standalone executable, use a trusted clean checkout with Node and npm installed. Run the following from the repository root with `SYNOD_WEB_DIST` unset.

```sh
npm ci
npx --no-install vite build --mode browser
cargo build --manifest-path engine/Cargo.toml --release -p synod-cli --features embed-ui
cargo test --manifest-path engine/Cargo.toml -p synod-web --features embed-ui
```

The binary is `engine/target/release/synod` on Unix and `engine\target\release\synod.exe` on Windows. Copy it onto PATH and run `synod ui` in the target directory. No adjacent static directory or Node installation is required. Use `synod ui --no-open --port 8765` for a chosen port and a private manual link.

[build.rs](../../engine/crates/synod-web/build.rs) uses the custom Vite IIFE layout. It copies exactly `index.html`, `synod.js`, `synod.css` and `favicon.svg` into Cargo's output directory. Missing inputs or incompatible HTML fail the build. It edits only the embedded HTML to allow same-origin connections and load the transport script before the deferred IIFE. `/` and `/index.html` serve that HTML. The remaining files have explicit JavaScript, CSS and SVG MIME types. The server supplies `/bootstrap.js` itself. No directory walks, runtime disk fallback, source maps, alternate SPA paths or arbitrary files are served.

For isolated builds set `SYNOD_WEB_DIST` to the absolute path of the trusted browser-mode build output before invoking Cargo. Never use demo artifacts. The script validates the layout, not the provenance of a JavaScript bundle. Asset selection uses fixed names and introduces no timestamps. For repeatable releases retain the generated dependency lock and toolchain versions with the release inputs. The release branch tracks `engine/Cargo.lock` for reproducible dependency resolution. `dist/` remains a generated build output.

## Browser adapter

The synchronous bootstrap script installs a frozen `window.synodWeb` object. Every read awaits the same single-use exchange. The helper validates the exchange version and bearer format before issuing any metadata request. The [adapter](../../apps/web/src/runtime/webRuntime.ts) calls `read('health')`, `read('session')` and `read('capabilities')`. Each returns a promise with untrusted data. Only validated replies produce a connected view. Complete [conversation methods](conversation-http-v1.md#browser-integration) and provider metadata enable the [React chat workspace](frontend-runtime-v1.md#browser-conversations). A metadata-only server retains the connection view.

The helper limits metadata requests and ordinary operations to eight seconds. Streaming chat and workflow subscriptions allow 150 seconds. Conversation and project HTTP failures expose a structured public code. A 401 or 403 maps to `authentication`, an interrupted exchange to `bootstrap`, invalid data to `malformed`, an incompatible version to `version` and an interrupted metadata read to `disconnected`. Only the last case offers connection retry. It keeps the original helper, rechecks all three endpoints and never repeats the POST. A restarted process requires the new launch link. A standalone page with no helper never probes local ports or selects demo automatically.

## Future reauthorization

Refresh discards the helper and its bearer. Restart `synod ui` for a fresh launch link. A future server could support an explicit reauthorization action in the initiating terminal. Bind a new short-lived, single-use ticket to the running session and exact listener, invalidate earlier tickets, and rotate the bearer on successful exchange. Require a trusted user action and limit attempts. Never grant a new ticket based solely on a loopback request. This flow is not implemented.

## Conversation streaming and capability discovery

The session helper uses authenticated same-origin fetch for incremental SSE on the messages POST. It never puts credentials in the URL. See [stream semantics](conversation-http-v1.md#stream-contract) for cancellation, disconnect and recovery.

The top-level conversation and streaming booleans describe backend implementation. They grant no workspace permissions and do not establish provider availability. In `provider`, `configured` means a nonempty explicit endpoint was supplied, `valid` means endpoint and header syntax passed validation, and `streamRequested` describes upstream preference. The default local endpoint is available when configured is false. `reachability` starts as `unknown`. A received HTTP response sets `reachable` even for a refused key. A connection failure sets `unreachable`. This is the last transport observation, with no background probes or model readiness guarantee. The metadata omits the provider address, model, credentials, conversation contents and paths.
