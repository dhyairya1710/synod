# Boss v1 behavioural contract

Baseline `decb11c7d72d42de50ce06719732fa3b79ae0647`. This describes the desktop host for compatibility testing. Read [migration gaps](boss-migration-gaps.md) before treating any observable effect as a target requirement. The [fixture specification](../../tests/fixtures/boss-v1/README.md) defines replay and maps coverage.

The authority here is `apps/electron/main/boss.ts` with `packages/shared/workflows/boss.ts`. The renderer chains separate approve → run and apply → run calls (`packages/ui/components/BossPanel.tsx`). A host request alone never performs that second action. The browser preview simulates stages in memory and hashes a different input (`packages/demo/adapters/bossPreview.ts`). The CLI in `CONTRACT.md:5–37` has its own step model.

## API and records

UTF-8 JSON conventions below use S for string, N for number, B for boolean, [] for array and ? for optional fields. Omit absent properties. Null is meaningful for file absence. Object keys and enum strings are case-sensitive. The Model function is an execution interface, never serialized.

| Type | Shape |
|---|---|
| Routes | {triage_grill:S, plan:S, build:S, verify:S, compactor:S} |
| Model | (route:S, system:S, input:S) → Promise of S |
| Brief | {goal:S, repo:S, stack:S, acceptance:S, edge:S, reads:S[], writes:S[], ui:B, models:Routes} |
| Files | Map of relative names to UTF-8 text or null |
| Session | {id:S, digest:S, boundary:S, brief:Brief, stage:Stage, updated:S, version:N, plan:S, summary:S, report:S, repairs:N, evidence:S, proposal:Files, snapshot:S, changed:S[], originals?:Files, priorBoundaryHash?:S, newPaths?:S[], checks?:S[], recovery?:Recovery, backupName?:S, previousReport?:S, restored?:B, usage?:N, log?:S} |
| Recovery | Map of proposed paths to written, pending or conflict |
| Row | {id:S, stage:Stage, updated:S, goal:S} |
| Answer | {questions?:S[], greeting?:S, session?:Session, prompt?:S} |

See `packages/shared/workflows/boss.ts`. Stage takes one of the ten states below. Lock initializes empty text for plan, summary, report, evidence and snapshot, zero repairs, empty proposal and changed list. The first durable version is 1. Times are UTC ISO strings and generated IDs are UUIDs.

| BossAPI method | Input | Return and errors |
|---|---|---|
| request | One Request below | Promise of Answer. Rejections are thrown errors, with no stable wire code. One in-flight request per host, concurrent requests reject as busy. |
| list | None | Promise of Row[] ordered descending by updated. Missing root gives []. Invalid names and unloadable sessions are omitted. Other directory read failures propagate. |
| stop | None | Bridge resolves void. Host synchronously signals the current controller if any and clears interview binding. No persistent cancellation or cleanup guarantee. |

Sources are `apps/electron/preload/preload.ts`, `apps/electron/main/main.ts`, `apps/electron/main/boss.ts`. IPC requires a trusted main document and validated arguments. The domain host does not duplicate every transport check.

### Request union

| action | Required besides action | Optional | Success |
|---|---|---|---|
| ask | goal:S, models:Routes | reply:S | greeting only, questions only or interview prompt only |
| lock | brief:Brief | — | session |
| open | id:S | — | session, including computed recovery map when interrupted |
| approve | id:S, digest:S, version:N | reply:S ignored | session |
| run | id:S, digest:S, version:N | reply:S for handoff | session, plus prompt when awaiting manual input |
| apply | id:S, digest:S, version:N | reply:S ignored | session |
| accept | id:S, digest:S, version:N | reply:S ignored | session |
| cancel | id:S, digest:S, version:N | reply:S ignored | session |
| restore | id:S, digest:S, version:N | reply:S ignored | session |
| undoLock | id:S, digest:S, version:N | reply:S ignored | session |

IPC checks a record and limits serialized request length to 1,000,000 JS code units. Its text predicate requires nonblank, NUL-free strings up to 65,536 units. Ask requires text goal and truthy models, lock an object brief. Other actions require a UUID-shaped ID. Except open they also require text digest, integer version 1–10,000 and string reply if supplied. Host load separately accepts only 36 characters matching [0-9a-f-] and checks stored ID equality. Unknown extra fields are not generally rejected. See `apps/electron/main/validation.ts` and `apps/electron/main/boss.ts`.

### Admission

- Ask checks a nonblank goal of at most 16,000 JS units. A recognized standalone greeting returns “Hello! What would you like to work on?” before domain route validation. Local questions depend on bug and UI keywords. A nonlocal lead supplies exactly three nonblank strings of at most 300 units as JSON. The last two questions are host-defined. A guided lead first emits a prompt, then accepts a pasted reply up to 16,000 units. A direct lead rejects supplied replies. Each ask clears the prior key. Only questions establish a volatile binding to H([goal,models]). Restart or stop loses it.
- Exactly five route keys are required. Values are recognized @agent IDs or 1–120 ASCII word, dot, slash, colon or hyphen characters. Local is limited to interview and compactor. Manual is forbidden there. Guided agents can interview but cannot compact. @codex invokes the CLI, other recognized agents use handoff. Named models use the configured HTTP provider. Defaults are local, manual, manual, manual, local in Routes order.
- Brief text fields must be nonblank, NUL-free and at most 16,000 units. A greeting goal fails. UI must be boolean. Each path list allows up to 24 entries. The union deduplicates exact strings and rejects case variants. Each path is at most 240 units, split on forward slash. Components match `^[\w-][\w. -]*$` with ASCII word characters, no trailing space or dot. Deny protected components including AGENTS.md, SKILL.md, plugins.json, STATE.md, PLAN.md, node_modules, con/aux/prn/nul, com or lpt plus digit, credentials, secret(s), id_rsa and their dot suffixes, and pem/key/pfx extensions, case insensitive.
- Lock expands supported home shorthand, requires an absolute directory and resolves the real path. Reject filesystem root and paths starting with the Boss storage root. Parents must exist. Metadata checks reject symlinks, aliases, nonregular or multiply linked files and files over 512,000 bytes. Read-only missing inputs fail. Absent editable leaves are recorded in newPaths. Content reads require lossless UTF-8 without zero bytes. Reads and writes together form the readable scope.

Sources are `packages/shared/workflows/boss.ts`, `packages/shared/utils/agents.ts`, `apps/electron/main/validation.ts`, `apps/electron/main/boss.ts`, `apps/electron/main/agents.ts`, `apps/electron/main/bossMemory.ts`.

## State machine

Interview and brief review are transient. They have no persisted Stage. Each journal event below increments version and updates time once. A successful nonempty apply usually increments twice. A returned handoff prompt does not advance the durable version. Failure descriptions identify the relevant guard. I/O failures may leave intermediate state as described below.

| Current | Action and preconditions | Next | Project effect | App data | Provider | Failure |
|---|---|---|---|---|---|---|
| No task | ask, valid goal | No task | None | Volatile key only | Optional interview | Invalid route, reply or questions |
| Interviewed | lock, matching binding and valid brief | WAIT_APPROVAL | Install managed AGENTS.md | Optional backup, LOCK | None | Scope, prior boundary or install failure |
| Any saved | open, valid checkpoint | Same | None, inspect during RECOVERY | Read only | None | Missing or inconsistent state, recovery guard |
| WAIT_APPROVAL | undoLock, matching prior backup | CANCELLED | Restore AGENTS.md | RESTORE_BOUNDARY | None | Missing backup or drift |
| WAIT_APPROVAL | approve, current boundary and unchanged editable presence | PLAN | Read scope | APPROVE with snapshot | None | Stale grant, changed presence or unreadable input |
| PLAN, BUILD, VERIFY | run, handoff without reply | Same | Read scope | No save | Possible compactor only | Context admission failure |
| PLAN | run, valid text | BUILD | Read scope | PLAN and plan journal | Planner or pasted response | Empty or oversized plan |
| BUILD | run, valid summary and file map | REVIEW | Read scope | BUILD with proposal and originals | Builder or pasted response | Malformed or unapproved replacement |
| REVIEW | apply, no edits | VERIFY | Read only | APPLY | None | Drift |
| REVIEW | apply, nonempty validated proposal | RECOVERY | No product writes yet | Backup then APPLY_STARTED | None | Backup or checkpoint failure |
| RECOVERY | same apply continues or explicit resume, no conflict | VERIFY | Replace remaining files, reread | APPLY | None | Interruption, conflict or failed reread |
| RECOVERY | restore, valid boundary and recovery record | CANCELLED | Restore matching existing files | RESTORE | None | Guard or replacement failure |
| VERIFY | run, pass and no host failures | ACCEPT | Read scope | VERIFY with evidence | Reviewer or pasted response | Invalid status or evidence |
| VERIFY | run, unsuccessful, nonblocked, writes allowed, repairs < 2 | BUILD | Read scope | VERIFY, increment repairs | Reviewer or pasted response | Invalid report rejects without transition |
| VERIFY | run, other unsuccessful outcome | BLOCKED | Read scope | VERIFY | Reviewer or pasted response | Invalid report rejects without transition |
| ACCEPT | accept, current evidence, nonempty report, clean checks | DONE | Read scope | ACCEPT | None | Drift or unavailable action |
| Any open except RECOVERY | cancel, current request | CANCELLED | None | CANCEL | None | Stale request |
| DONE, BLOCKED, CANCELLED | mutation | Same | None | No save | None | Closed or stale |
| Any | stop or list | No direct transition | None directly | No direct save | Abort signal or none | An in-flight action may already have effects |

All unlisted mutations reject. Open normally returns before the live boundary guard. Cancel also bypasses that guard after version and closed-state checks. RECOVERY forbids ordinary cancel. Guarded mutations revalidate root identity, installed text and signature. Outside recovery the current scoped hash must match any nonempty snapshot. See `apps/electron/main/boss.ts`.

```mermaid
stateDiagram-v2
  [*] --> Interview : ask returns questions
  Interview --> WAIT_APPROVAL : lock
  WAIT_APPROVAL --> PLAN : approve
  WAIT_APPROVAL --> CANCELLED : undoLock or cancel
  PLAN --> BUILD : run
  BUILD --> REVIEW : run
  REVIEW --> RECOVERY : apply edits
  REVIEW --> VERIFY : apply empty
  RECOVERY --> VERIFY : finish or resume apply
  RECOVERY --> CANCELLED : restore
  VERIFY --> ACCEPT : clean pass
  VERIFY --> BUILD : repair available
  VERIFY --> BLOCKED : blocked or no repair
  ACCEPT --> DONE : accept
  PLAN --> CANCELLED : cancel
  BUILD --> CANCELLED : cancel
  REVIEW --> CANCELLED : cancel
  VERIFY --> CANCELLED : cancel
  ACCEPT --> CANCELLED : cancel
```

Read-only operations, prompt returns and rejections are omitted from the diagram.

## Integrity and persistence

### Hash and serialization rules

H(x) is the SHA-256 hex digest (digits and a–f) over the UTF-8 bytes of JavaScript JSON.stringify(x), including JSON quotes for strings. No key sorting, whitespace, BOM insertion, newline conversion or Unicode normalization. Use ECMAScript property order, including ascending integer-index keys before other insertion-ordered keys. Omitted undefined object values disappear. An undefined array entry becomes null. String length limits count UTF-16 code units unless explicitly byte-based.

1. Render G = boundary(id, brief) using the canonical repository path. The template interpolates task ID, indented quoted goal, and two-space pretty JSON policy. Encode backtick and less-than as literal JSON Unicode escapes in inserted JSON. Policy spreads the brief after id, unions reads then writes, filters route capabilities by enabled plugins and scope, lists enabled tools, optional UI skills, checks and repair_limit 2. See `packages/shared/workflows/boss.ts`.
2. Preserve prior instructions, separating nonempty inherited text with LF if needed. Replace the last managed section only if its referenced session matches the full current text and repository. Append `<!-- SYNOD managed boundary <id> -->`, LF and G to form installed text I. Back up the complete old file if present and retain H(old). Limit I to 512,000 bytes. Check prior text again, save LOCK, then install I. See `apps/electron/main/boss.ts`.
3. Digest = H([I,G,[promptPrefix,pluginPolicy,instructions,endpointOrLoopback,skillIndex,contextEnvironmentStringOrNull]]). The fallback endpoint binding is the literal string `loopback`. An unset capacity hashes as null even though execution defaults to 32768. The resolved provider binary and skill body are not independently hashed. Digest is a consistency check, not a keyed authenticator.
4. Mutations require exact stored digest and current version. Approval sets snapshot = H(scoped Files), in reads-then-writes order, with null for missing editable files. Earlier contents are not frozen at lock. Apply hashes the scoped map overlaid by proposal, then compares against a fresh read. Replaying a prior version fails.
5. Generated UUID, canonical absolute repository path, raw template and prompt line endings, environment and object order change real digests. Compare using actual inputs before any normalization. The fixture manifest supplies a symbolic LF vector for portable comparison. A Rust reader must retain original serialization order for legacy hashes.

### Stages and checks

Stage input contains boundary, prompt, stage instructions, optional VERIFY UI skill, projected history and current revision, scoped files, plan, changed paths and stage-specific findings or checks. After obtaining a reply the host rechecks boundary and scope before recording the receipt. Handoff accepts pasted stage text. Direct routes reject pasted stage replies. JSON parsing strips optional outer Markdown fences.

Plan, summary and evidence are nonblank strings up to 16,000 units. Build returns {summary:S, files:object}. Every entry must be an approved write with nonblank NUL-free text up to 512,000 UTF-8 bytes. No deletion. Equal replacements disappear. Empty proposals allow answer-only review. Verify returns {status:pass|fail|blocked, evidence:S}. Host checks all scoped files for empty or missing contents and parses files ending in .json (case sensitive). A claimed pass cannot override a failed check. Report stores provider evidence text. Evidence stores the current snapshot hash, including on failed review. Accept rechecks both the evidence identity and host checks. No project test command runs in this host.

See `apps/electron/main/boss.ts`, `packages/ui/review/ChangeReview.tsx`.

### Journal and recovery

Under the application-owned boss task directory, save stages the complete session in session.pending.json, appends a single LF-terminated Markdown bullet to STATE.md, optionally appends PLAN.md, then renames pending to session.json. STATE rows contain {checkpoint:H(session), seq:version, time:updated, event, stage, digest, revision:snapshot, changed, repairs, evidence, report, log?}. PLAN rows add plan. Load checks the final STATE checkpoint against session then pending, validates identity and brief, and rejects mismatches. This is not the full hash chain envisioned by `boss/MEMORY.md:5–12`. See `apps/electron/main/boss.ts`.

A nonempty apply saves originals in a unique *.before.json and persists originals plus backupName before replacement. Each replacement uses an exclusive flushed sibling temporary file then rename. Existing matching content is skipped. Unexpected content rejects. Recovery uses session originals and proposal, with the backup name required. It does not reload the before file to determine progress. Open computes pending for original, written for proposed, conflict otherwise. Resume refuses any conflict or mismatch after substituting originals into the scope. Restore only overwrites still-matching replacements with string originals. New files and external changes remain. Restore persists recovery status and cancellation. Successful apply clears proposal, originals and backupName, resets verification fields, carries previousReport and records changed names. See `apps/electron/main/boss.ts`.

### Memory and receipts

History projects STATE rows into compact JSON strings {seq,event,changed,report}. Capacity must be a safe integer ≥8192. Reserve min(4096, ceil(0.15 × capacity)). Estimate ceil((prefix.length + JSON.stringify(history).length) / 4) plus reserve. Keep the latest two records and fixed context. Reject if these reach 70%. Compress older history at 70% toward 55%, at most three shrinking passes. External chunks use floor(1.7 × capacity) characters, at most twelve per pass. Local compaction uses structured events. Summaries require exactly four string arrays named decisions, modified_files, open_blockers and source_refs, with nonempty source_refs. Escape less-than in the compacted JSON array and wrap in compacted_memory tags. Result is {history:S[], usage:N}, usage rounded up in percent. Reference existence is not independently validated.

Responses ≤4096 bytes and ≤40 lines are logged inline. Larger responses are pattern-redacted into .agent/tmp/UUID.log and represented by a JSON string {status:S, exit_code:null, failing_lines:S[], log_path:S} with at most five matching lines of up to 240 units. Receipt writing precedes response validation. A rejected oversized response may therefore leave a log. See `apps/electron/main/bossMemory.ts`, `boss/plugins.json:52–59`, `apps/electron/main/boss.ts`.

## Compatibility policy

**Preserve** interview and route binding, explicit brief confirmation and separate authority approval, exact scope, stale-request rejection, review before publication, answer-only tasks, independent evidence checks, bounded repairs, terminal states, recoverable history and preservation of external edits.

**Retain temporarily for legacy interoperability** JS hashes and field order, Markdown checkpoints, full text replacement limits, approximate context accounting, volatile interview keys, current prompt conventions and separate host requests. A versioned importer may replace the storage representation once compatibility is demonstrated.

**Replace deliberately** original-checkout AGENTS installation at confirmation, in-place apply before verification, mutable proposals, process-wide or host-wide cancellation, race-prone file comparisons, incomplete crash recovery and unauthenticated checkpoint assumptions. Current characterization fixtures document these effects for the v1 adapter. A future safer runtime must declare deviations and prove the replacement requirements in the gap register. Do not silently relax the legacy assertions or require unsafe writes in the target runtime.
