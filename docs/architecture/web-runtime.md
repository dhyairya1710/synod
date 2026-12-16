# Web Runtime Architecture

The Rust-backed browser application (`apps/web/` paired with `engine/crates/synod-web/` and `engine/crates/synod-conversation/`) is Synod's permanent production target.

## Entry Points and File Ownership

- **HTML shell:** [`apps/web/index.html`](../../apps/web/index.html)
- **Renderer bootstrap:** [`apps/web/src/main.tsx`](../../apps/web/src/main.tsx) -> [`createRuntime.ts`](../../apps/web/src/runtime/createRuntime.ts)
- **Session state machine:** [`webRuntime.ts`](../../apps/web/src/runtime/webRuntime.ts) + [`WebStatus.tsx`](../../apps/web/src/runtime/WebStatus.tsx)
- **Browser chat store:** [`chatSession.ts`](../../apps/web/src/runtime/chatSession.ts) + [`BrowserWorkspace.tsx`](../../apps/web/src/runtime/BrowserWorkspace.tsx)
- **HTTP/SSE adapter:** [`webConversation.ts`](../../apps/web/src/adapters/webConversation.ts)
- **Rust server & bootstrap script:** [`engine/crates/synod-web/`](../../engine/crates/synod-web/src/lib.rs)

## Bootstrap and Authentication Flow

```mermaid
sequenceDiagram
  participant CLI as synod ui
  participant Browser as Browser Tab
  participant WebSrv as synod-web (127.0.0.1)
  participant Chat as synod-conversation (SQLite)

  CLI->>WebSrv: Bind 127.0.0.1:port, generate 256-bit ticket & bearer
  CLI->>Browser: Launch http://127.0.0.1:port/#bootstrap=<ticket>
  Browser->>WebSrv: GET / (returns embedded index.html + /bootstrap.js)
  Note over Browser: bootstrap.js strips fragment via history.replaceState
  Browser->>WebSrv: POST /api/v1/bootstrap (Authorization: Bootstrap <ticket>, Origin)
  WebSrv-->>Browser: 200 {"version":1,"token":"<bearer>"}
  Note over Browser: Bearer stays inside JS closure (window.synodWeb)
  Browser->>WebSrv: GET /api/v1/health, /session, /capabilities (Bearer)
  WebSrv-->>Browser: Capabilities (conversation:true, streaming:true, workflows:false)
  Browser->>WebSrv: POST /api/v1/conversations/{id}/messages (Bearer, Origin)
  WebSrv->>Chat: Admit user + streaming placeholder, spawn upstream SSE
  Chat-->>Browser: text/event-stream deltas + terminal persisted message
```

## Security Guarantees Implemented in `synod-web`

1. **Single-interface loopback:** Binds strictly to IPv4 `127.0.0.1` ([`server.rs`](../../engine/crates/synod-web/src/server.rs)); no `--host` override exists.
2. **Host and Origin pinning:** [`http.rs`](../../engine/crates/synod-web/src/http.rs) rejects absolute-form request targets, mismatched `Host` headers (`400 invalid_host`), query strings (`400 unexpected_query`), and mismatched `Origin` headers (`403 invalid_origin`). All mutations and `/api/v1/bootstrap` require the exact listener `Origin`.
3. **Single-use ticket & memory-only bearer:** [`auth.rs`](../../engine/crates/synod-web/src/auth.rs) compares 64-hex secrets in constant time (`subtle::ConstantTimeEq`), enforces a 120-second bootstrap TTL and an 8-hour session TTL, and keeps the bearer solely in [`bootstrap.js`](../../engine/crates/synod-web/src/bootstrap.js)'s JS closure (no cookies, `localStorage`, or `sessionStorage`).
4. **Hardened headers:** Every response carries `Cache-Control: no-store`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, and strict CSP (`frame-ancestors 'none'`, `connect-src 'self'`).
5. **Embedded asset allowlist:** [`assets.rs`](../../engine/crates/synod-web/src/assets.rs) compiles only `/`, `/index.html`, `/bootstrap.js`, `/synod.js`, `/synod.css`, and `/favicon.svg` into the binary under `--features embed-ui` via [`build.rs`](../../engine/crates/synod-web/build.rs). No filesystem serving or directory traversal paths exist.
6. **Fail-closed browser guard:** `createRuntime.ts` rejects `#synod-desktop` or an unexpected `window.electronAPI` object with a desktop error rather than falling back to demo mode.

## Current Limitations

- **Refresh invalidates the tab session:** Because the bearer lives only in a closure and bootstrap tickets are single-use, reloading the page requires restarting `synod ui` for a new launch link (`reauthorization` is documented as unimplemented in [`web-runtime-v1.md`](../contracts/web-runtime-v1.md)).
- **Chat-only capability surface:** `/api/v1/capabilities` reports `workflows: false`, `terminal: false`, `fileModification: false`, and `workspaceInspection: false`. Switching to the **IDE** mode in [`BrowserWorkspace.tsx`](../../apps/web/src/runtime/BrowserWorkspace.tsx) displays a truthful `Chat-only session` notice rather than simulating local files or workflows.
- **Per-profile SQLite lock:** [`synod-conversation/src/store.rs`](../../engine/crates/synod-conversation/src/store.rs) holds an exclusive SQLite lock (`conversations.sqlite3` under `%LOCALAPPDATA%/synod/chat-v1` on Windows or `$XDG_DATA_HOME`/`~/.local/share` on Unix), rejecting concurrent `synod ui` instances on the same profile with `409 store_busy`.
