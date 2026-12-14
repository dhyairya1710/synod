# Local web runtime v1

Phase 04A provides a loopback transport and authenticated metadata. The [React runtime](frontend-runtime-v1.md) still reports web unavailable. The desktop [conversation host](conversation-v1.md), Boss and [Rust execution runtime](rust-runtime-v1.md) retain their existing owners. No chat, file, terminal, job or workflow operations are mounted.

## Launch and lifecycle

Run `synod ui` from the intended workspace. The CLI accepts `--port 0` (the default), an explicit port through 65535, and `--no-open`. There is no host flag. Startup bypasses SQLite even if the global `--db` option is supplied. It canonicalizes the current directory without listing or modifying project contents. This path stays private to the process and grants no access.

1. [Bind](../../engine/crates/synod-web/src/server.rs) only to IPv4 `127.0.0.1`. Derive the exact authority from the bound socket. An occupied port fails before browser launch. Retry with `--port 0`.
2. Generate two independent 32-byte values using OS randomness. Failure aborts startup. Print only the public origin and stop hint on stdout.
3. Run Axum on a current-thread Tokio runtime. Hyper HTTP/1 handles at most 64 active connection tasks. Each connection carries one request, with 48 headers, a 16 KiB parser buffer, a five-second header deadline and a 15-second total lifetime. The OS backlog supplies backpressure. Bodies are forbidden. There is no job queue.
4. Unless `--no-open` is set, request a browser through Windows URL association, macOS `/usr/bin/open` or Unix `/usr/bin/gio open`. No command interpreter is launched. A ten-second launcher timeout or reported failure enables the same manual fallback as `--no-open`. A successful OS handoff cannot confirm that a tab loaded.
5. Ctrl+C, Unix SIGTERM or Windows Ctrl+Break stops acceptance. Active connections have two seconds to finish before cancellation. Runtime shutdown allows one more second for blocking work. Closing a tab does not stop the process.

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
| `GET /api/v1/capabilities` | Version 1, boolean `embeddedFrontend`, and false values for `conversation`, `workflows`, `streaming`, `terminal`, `fileModification` and `workspaceInspection` |

HEAD on a GET endpoint uses the same authorization. Unknown API paths require authentication too. The API never falls back to index HTML. No endpoint accepts a query string or request body.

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

The public entry document and scripts carry no credentials. Responses disable caching, MIME sniffing, referrers and framing. The content policy permits same-origin scripts and connections, local or data images and fonts, and the existing renderer's inline styling. Popups and cross-origin resource inclusion are restricted. The server has no filesystem route or proxy.

Loopback HTTP relies on the local machine and a trusted build. A malicious local process, compromised browser, hostile same-origin script, installed service worker on a reused origin or machine administrator is outside the protection offered here. Headers can be forged by native programs. Never treat an origin or port as sufficient authority. There is no sandbox, secure remote transport or project permission model. Future privileged routes need independent authorization for the operation and workspace.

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

For isolated builds set `SYNOD_WEB_DIST` to the absolute path of the trusted browser-mode build output before invoking Cargo. Never use demo artifacts. The script validates the layout, not the provenance of a JavaScript bundle. Asset selection uses fixed names and introduces no timestamps. For repeatable releases retain the generated dependency lock and toolchain versions with the release inputs. The repository ignores `engine/Cargo.lock` and `dist/`. Building with no Rust lock can resolve newer compatible dependencies.

## Frontend adapter handoff

The existing React application can still report web unavailable after a successful bootstrap. It does not consume these APIs yet. A future web adapter should feature-detect the in-memory `window.synodWeb.read` function and call `read('health')`, `read('session')` and `read('capabilities')`. Check the API version and feature booleans before enabling controls. Handle absent credentials, expiry and disconnected states explicitly. Never retry a mutation automatically or substitute demo mode on failure.

Keep authentication inside the transport. For future streaming, extend the same helper to use a same-origin fetch with an Authorization header, a readable response stream and AbortSignal. Native EventSource cannot set arbitrary headers. Never put credentials into a stream URL. Ownership, durable event IDs, replay, reconnection, cancellation and tool permissions are separate work. Reuse existing runtime supervision and workspace coordination before exposing execution.
