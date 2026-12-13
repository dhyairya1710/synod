# Synod

Synod is a local-first desktop orchestrator. New tasks use Boss AI. Existing engine runs remain in SQLite and keep their Flow, Graph and CLI controls.

## Boss AI

On Windows, double-click **Start Synod.cmd** after building. For an offline demo, open `index.html` and choose **Open demo**.

On first launch, choose your Boss AI and optionally a project folder. Check the team summary, open Synod, or try an in-memory sample review. Setup makes no model requests and never edits the project. **Skip setup** opens the workspace immediately. Reopen it from **Settings → Open setup**. Closing midway resumes at the current step. The demo keeps separate progress and offers a simulated workflow or an interview by copy and paste. Later demo stages are simulated.

1. Select your project with **Choose folder**. The composer’s **Boss AI** button displays the current lead once selected. Use **Customize delegation** to choose the planner, builder, verifier and compactor. A greeting stays conversational. Enter a goal or paste a task to start the five-question interview.
2. Define the stack, expected result, edge cases and exact paths relative to your project. Use forward slashes. Editable files are readable. Leave both lists empty for writing or analysis without project files. Use regular UTF-8 files in existing directories. Keep secrets out of the task, project instructions and file list.
3. **Review brief** displays the decisions. **Confirm & write AGENTS.md** checks file paths and backs up existing AGENTS.md in the desktop app data folder, preserves prior project instructions and installs the generated boundary. Only one managed boundary is current per workspace. Preview the managed section in the brief. Check inherited rules yourself, especially requirements expressed in prose. If a previous file existed, you can restore it and cancel before approving.
4. **Approve & start Plan** approves the displayed digest. Inspect the plan before running Build. Compare the line changes and complete replacement texts before applying them. With no edits, **Verify answer** checks the text result. The host checks the scope and source revision and saves pre-edit contents. Apply starts a fresh Verify request. The verifier reports evidence, with at most two repair rounds. Accept the result after checking that evidence.
5. Select a task in Recent tasks to resume it. Cancellation prevents further work and leaves prior edits and the boundary on disk. If files or instructions drift, start a fresh brief. When a write stops partway through, reopen the task. **Resume & verify** skips saved files and refuses to overwrite conflicts. **Restore & cancel** restores existing files only if their contents still match the proposal. It keeps new files and external edits. A failed Verify can be retried without applying again.

### Model choices

The desktop checks known installation locations and, on Windows, selected Store packages. **Rescan** refreshes the list. Detection does not sign in, call a model or test account access.

- **Codex** delegates through the native Codex CLI. Install and sign in to a compatible current CLI. If detection misses it, set SYNOD_CODEX_BIN to the absolute path of the trusted executable before starting Synod. A configured override takes priority. Synod sends prompts over stdin, uses an isolated temporary directory, requests read-only ephemeral operation and disables shell execution, plugins, hooks, apps and web search. The CLI receives task content for its assigned stages, including approved files where applicable. Account usage may incur charges.
- **Antigravity, ChatGPT, Claude and Cursor** use guided handoffs when detected. Copy the prompt to the chosen app and return its response. For the opening interview, paste a JSON array of three questions. Synod asks two more about scope and routing. After approval, use the same handoff for any manual stages. Synod never reads another app’s conversation.
- **Model server** takes a model ID. **Manual handoff** keeps the built-in interview. Customize any stage before submitting your goal. An existing interview retains its original assignments.

The **local** interview and compactor are built-in deterministic routines. **manual** runs Plan, Build and Verify through copy and paste, without an account. Select **Copy prompt**, use a trusted model, then paste its answer. Plan takes text. Build takes JSON such as `{"summary":"Updated copy","files":{"note.txt":"Full replacement text"}}`. Verify takes `{"status":"pass","evidence":"Specific evidence for the stated criteria"}`. Other statuses are fail and blocked.

Enter a model ID instead of a preset to use a tool-free chat completions endpoint. Each route can have its own ID. The default endpoint is http://127.0.0.1:11434/v1/chat/completions. For a different trusted endpoint, set SYNOD_CHAT_URL before launching Electron. Use HTTPS outside loopback. SYNOD_CHAT_KEY optionally supplies a bearer token. Never enter credentials in the model fields. Set SYNOD_CONTEXT_TOKENS to a conservative capacity shared by the routes, default 32768. Named routes send the relevant goal, instructions, approved source and context to that endpoint. Choose a small, fast model for compaction.

The Electron host enforces the stage sequence, file lists, basic integrity and JSON checks. It does not execute model-provided commands. Manual responses and model reviews are assertions, not independent execution of project tests. Verify performance and other runtime claims separately. The trusted user terminal and existing legacy tasks operate independently of Boss AI. Use trusted workspaces only.

See [the prompt](boss/SYSTEM_PROMPT.md), [boundary template](boss/templates/AGENTS.md), [routes](boss/plugins.json) and [memory design](boss/MEMORY.md). Host state lives under Electron userData/boss/<task-id> with STATE.md, PLAN.md, session.json, backups and .agent/tmp receipts. Keep that directory private. The app stores source and task records locally until you remove them. The host estimates request size, preserves locked facts and recent records, and compresses older state at 70%. Oversized pinned inputs require a smaller scope. The browser preview uses simulated stages in memory only.

## Desktop development

Use a current Node 24 installation with npm, stable Rust with Clippy, Git, a C toolchain and a POSIX shell. On Linux install the build prerequisites for node-pty and a keyring for encrypted settings. Use wl-clipboard on Wayland or xclip/xsel on X11 for clipboard handoff. Install and authenticate the Claude or Codex CLI runners you intend to use.

~~~sh
npm ci
cargo build --workspace --manifest-path engine/Cargo.toml
npm run dev
~~~

Electron resolves the engine from `SYNOD_BIN`, local debug or release builds, or PATH. Runner overrides are `SYNOD_CODEX_BIN` and `SYNOD_CLAUDE_BIN`. Use only trusted workspaces and commands. Agent prompts can include source, diffs and logs. A clipboard handoff copies the prompt to the system clipboard.

## Existing engine runs

- Ctrl/Cmd+N opens a new Boss task. Enter submits the goal. Shift+Enter inserts a line. Ctrl/Cmd+K searches runs.
- Select a step with the mouse or arrow keys. Press 1, 2 or 3 for Summary, Diff or Stream. Pan by dragging or scrolling. Use the graph controls to zoom or fit.
- Ctrl/Cmd+R runs the ready batch. A approves, F opens feedback and R runs or retries the selected step. Steer creates a revision without consuming a fix retry. Auto can approve and advance up to six batches.
- Reload cancels active desktop jobs. After an interruption, inspect the working tree and run `synod status` or `synod recover --run-id UUID` before retrying. See [CONTRACT.md](CONTRACT.md) for CLI flags, recovery, events and exit codes.

## Browser and demo

After `npm ci`, use `npm run dev:demo` to start the demo directly or `npm run dev:web` to test the ordinary browser launch. This build has no web connection to the local engine. Choose **Open demo** on the unavailable screen to enter simulation. Use `npm run dev` for the desktop engine, saved runs and terminal.

For offline use, run `npm run build`, keep the generated `dist` folder together, then open the project’s `index.html` or `dist/index.html` and choose **Open demo**. The demo uses in-memory runs, has no project, provider or shell access, and keeps preferences in browser storage when available. Reload clears runs and requires a fresh choice on ordinary browser launches. See the [frontend runtime contract](docs/contracts/frontend-runtime-v1.md) for launch rules and smoke tests.

## Verification

~~~sh
cargo test --workspace --manifest-path engine/Cargo.toml
cargo clippy --workspace --all-targets --manifest-path engine/Cargo.toml -- -D warnings
npx tsc -b
npx vitest run
npm run lint
npm run build
~~~

Run on Linux for Unix process-group, clipboard, permission and signal integration tests. The build emits renderer assets in `dist/` and Electron entry points in `dist-electron/`. Build the Rust binary separately.

Dual licensed under [MIT](LICENSE-MIT) or [Apache-2.0](LICENSE-APACHE).
