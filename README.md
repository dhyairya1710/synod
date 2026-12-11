# Synod

A local-first engineering workspace for Claude CLI and Codex CLI. Inspect parallel workflow steps, review readable agent summaries and diffs, run verification, and approve each handoff.

## Interactive browser preview

```sh
npm install
npm run dev:web
```

Open the local URL printed by Vite. The preview starts with three sample runs and supports execution, cancellation, approvals, fixes, search, and creating runs. Its data is isolated in memory and resets on reload; all execution is simulated.

## Electron desktop

Build the Rust engine and start the desktop app:

```sh
cargo build --manifest-path engine/Cargo.toml
npm run dev
```

The desktop connects to the local engine through Electron IPC. The engine executable resolves from `SYNOD_BIN`, a local `engine/target/debug` or `engine/target/release` build, or `synod` on `PATH`. Install and authenticate the CLI runners you plan to use.

## Workspace controls

- Select a graph node to inspect Summary, Stream, Diff, or Verify.
- Approve a completed step to release its dependencies.
- Queue a fix or re-run within the step's retry limit.
- Drag the canvas to pan; use the floating dock to zoom or fit.
- Use `⌘/Ctrl N` for a new run, `⌘/Ctrl K` to search, `⌘/Ctrl R` to execute, and `⌘/Ctrl Enter` to approve. `F` opens a fix, `R` re-runs, and `?` lists shortcuts.

## Validation

```sh
npx tsc -b
npx vitest run
npm run build
```

The interface respects reduced-motion preferences and keeps execution state when switching between the orchestrator and Chat.
