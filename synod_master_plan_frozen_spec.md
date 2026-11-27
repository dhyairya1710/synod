# SYNOD — Master Plan & Frozen Specification

**Sprint Window:** November 27 – December 24, 2026 (27 Days)  
**Freeze Rule:** No stack rewrites, no side projects, no major scope changes until December 24.  
**Daily Split:** 7–8 hours Synod execution | 1–1.5 hours Class 11 PCM (non-negotiable daily floor).

---

## 1. Core Vision & Product Identity

**SYNOD** is a 100% open-source, local-first AI workflow runner built with a **Rust workflow engine** (`synod-core` + `synod-cli`) and an **Electron + React + TypeScript desktop shell**.

Instead of relying on unstructured, free-form AI chats that lose track of requirements or silently break code, Synod acts as an **AI harness governing AI harnesses**:

* **Rust owns the truth:** DAG dependencies, role contracts, concurrency limits, approval gates, revision tracking, loop circuit breakers, and stale-review invalidation.
* **The Desktop Shell owns presentation & local I/O:** Dual-mode interface offering both **Free-Form Chat** and **Windowed Workflow Mode**, where the user can inspect every bot's state/diff and prompt any individual bot directly (e.g., steering the UI bot yourself).

---

## 2. Business Model & Licensing (ArtCraft Model)

* **License:** Dual-licensed **`MIT OR Apache-2.0`**.
* **Local / BYOK Tier ($0 Forever):** 100% open-source desktop app, Rust engine, and CLI. Users bring their own local models (Ollama), CLI subscriptions (Codex CLI, Antigravity/manual handoffs), or API keys. Zero telemetry, zero cloud lock-in.
* **Future Monetization (Post-Launch Only):** Optional private hosted credit packs / subscriptions (similar to ArtCraft) for users who want one-click access to multi-model workflows (`Plan` on Model A → `Implement` on Model B → `Verify` on Model C) without managing multiple API keys. **Strictly deferred until after real users adopt the open-source release.**

---

## 3. Architecture & Locked Guardrails

### A. Bot Hierarchy & Execution Loop
1. **Boss AI:** Takes the user's goal, breaks it into tasks, adds a short directive per turn, tracks blockers, and coordinates fixes.
2. **Worker Bots (Editable Roles):** Planner, Implementer, UI Bot, or custom roles. Each has strict instructions and can use the project default model or a per-bot override.
3. **Mandatory Verifier Bot:** Reviews worker changes before any step can be approved.
4. **In-Place Bug Fix Protocol:** If the Verifier Bot catches a bug, it reports back to the Boss. The Boss waits for any active bots to finish, then prompts *only* the bot that caused the bug to fix it in place—saving tokens and time instead of rerunning approved upstream steps. Downstream dependent steps are automatically marked `Stale`.
5. **Direct User Steering:** In Windowed Workflow Mode, the user can directly prompt any individual bot. Direct steering increments that step's revision and marks downstream steps `Stale`.

### B. Four Non-Negotiable Engine Guardrails
1. **Undo Safety Net:** Before every in-place Implementer run or bug fix, `synod-cli` snapshots repo state (`git stash` or commit hash) so a bad edit can be rolled back cleanly.
2. **Verifier With Teeth:** The Verifier Bot must run real deterministic shell checks (`cargo test`, `npx tsc --noEmit`, `npm test`) and evaluate actual exit codes alongside the real `git diff`—never trusting an LLM's verbal "looks good" over a compiler.
3. **Verbatim Context Injection:** To prevent telephone-game hallucinations, **Rust** injects the verbatim approved Plan, verbatim `git diff`, and verbatim Verifier error log into each turn; the Boss only appends a focused directive on top.
4. **Loop Circuit Breaker:** `synod-core` enforces a hard `max_retries` cap (e.g., `2`–`3`). If a bot hits the cap without passing verification, Rust forces the step into `StepStatus::Blocked("Max retries reached")` and hands control back to the user instead of burning quota.

### C. Hardware & Concurrency Scaling
* **Low-End PC / Safe Mode (`max_concurrency = 1`, Default):** Bots run strictly one by one inside the main repo folder—minimal RAM usage, no duplicate `node_modules`, no merge conflicts.
* **Parallel Mode (`max_concurrency >= 2`, Week 2+):** Independent `Ready` DAG branches can run simultaneously in isolated `git worktree` folders on machines with sufficient RAM.

### D. Storage, Security & Runners
* **Storage:** Embedded **SQLite (`rusqlite` bundled, WAL mode, `0600` file perms)** for fast, ACID-compliant, storage-efficient run history. API keys never touch SQLite (kept in OS `safeStorage` or local CLI auth).
* **Runners:** **Codex CLI** (`codex exec` / `resume` with read-only vs. workspace-write sandboxing) + **Manual Handoff** (paste-back for Antigravity or browser models).

---

## 4. Antigravity Multi-Instance Isolation Plan

To prevent context bloat and cross-layer hallucinations without introducing schema drift:

* **Weeks 1–2 (Agy #1 Only — Rust Core & CLI):** Work exclusively in `engine/`. Do **not** open Electron or UI instances yet.
* **End of Week 2 (`CONTRACT.md` Freeze):** Lock the exact JSON output of `synod status --json` and CLI command interface into a `CONTRACT.md` file at the repo root.
* **Week 3 (Agy #2 Electron Backend + Agy #3 React UI):** Open separate instances for `electron/` and `src/`, feeding the exact `CONTRACT.md` into both so neither can invent incompatible types or field names.

---

## 5. First Real-World Test Target: Albedo

Synod's Week 1 proof-of-work is running a real engineering change on **Albedo**—a browser-based, physics-driven rooftop solar yield and urban heat island simulator (OpenStreetMap Overpass API + Open-Meteo Solar Radiation API + solar geometry shadow polygons + cool-roof thermal physics).

* **Target:** Pick **one concrete file/function** inside `albedo/engine/` (e.g., solar altitude/azimuth helper or roof thermal heat-flux calculation).
* **Week 1 Exit Gate:** Complete that change through `Plan → Implement → Verify` via `synod-cli`, trigger at least one bug-fix rerun, and confirm that upstream `Plan` stays `Approved` while downstream `Verify` flips to `Stale`.

---

## 6. Four-Week Execution Roadmap

| Week | Dates | Focus | Hard Exit Gate |
| :--- | :--- | :--- | :--- |
| **Week 1** | Nov 27 – Dec 3 | `synod-core` (DAG, staleness, concurrency cap, circuit breaker, SQLite) + `synod-cli` (Codex + Manual) | `cargo test --workspace` green + 1 real Albedo `engine/` change completed in terminal |
| **Week 2** | Dec 4 – Dec 10 | Boss AI dispatch loop, editable role contracts, cross-model override, optional `git worktree` parallel mode, freeze `CONTRACT.md` | 2nd Albedo change using 2 different models/runners + clean SQLite replay |
| **Week 3** | Dec 11 – Dec 17 | Bridge Electron `main.ts` to `synod-cli --json`, fix Linux `node_modules` & `cwd` security bug, build Windowed Workflow UI | Visual workflow board + direct bot prompting driving Rust engine on Pop!_OS |
| **Week 4** | Dec 18 – Dec 24 | Linux `.AppImage` / `.deb` packaging, MIT/Apache-2.0 repo polish, README + 60-sec demo | Public GitHub release live (r/rust, Show HN) |

---

## 7. Daily Execution & Rust Learning Habit

No formal multi-meeting audits. Stick to a lean daily loop:

1. **60-Second Morning Boot:** Run `git status && cargo test --workspace`, read yesterday's 1-line starting task, and start coding immediately.
2. **Mid-Session Diff & Technical Grill (Trigger-Based):** Whenever a real unit of work finishes or breaks, inspect the `git diff` or compiler error and answer the **technical mechanics** (types, ownership, state transitions, edge cases—no vague verbal answers) before applying fixes.
3. **10-Minute End-of-Day Debrief:** Log what actually shipped, review 1 Rust concept encountered that day (paired with *The Rust Programming Language* Chapters 1–6, 8, 9, and 11), write or break/fix at least one small unit test by hand, and write the exact 1-line starting task for tomorrow.

### Pre-Flight Checklist Before Launching Agy #1
* [ ] Confirm Rust toolchain: `rustc --version && cargo --version`
* [ ] Confirm Codex CLI auth: `codex --version`
* [ ] Pick the exact Week 1 target file inside `albedo/engine/`