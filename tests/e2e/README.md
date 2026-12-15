# End-to-End Verification

## 1. Embedded Rust Web Server Smoke Test (Zero Extra Dependencies)

Build the web bundle and embedded binary, then run the smoke test:

```sh
npm run build:embedded
node tests/e2e/embedded-web-smoke.mjs
```

This verifies:
- `synod ui --no-open` binds loopback `127.0.0.1` on an ephemeral port.
- `/` serves the embedded browser entry HTML with `/bootstrap.js` and `connect-src 'self'`.
- `/synod.js` excludes Electron adapters and IPC channels.
- `/api/v1/health` rejects unauthenticated requests (`401`).
- Process shuts down cleanly on termination signal.

## 2. Full Authenticated Browser Interactive Flow

`synod ui` intentionally withholds `#bootstrap=<ticket>` when `stderr` is piped or redirected (per `docs/contracts/web-runtime-v1.md`).
To exercise full authenticated streaming, SSE stop, rename, delete, and SQLite persistence across restarts in a real browser, allocate a PTY (e.g. `node-pty`) or launch `synod ui` in an interactive terminal and navigate a Chromium/Edge browser to the printed launch link.
