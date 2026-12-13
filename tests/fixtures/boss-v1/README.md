# Boss v1 replay format

[Domain contract](../../../docs/contracts/boss-v1.md) · [Future safety requirements](../../../docs/contracts/boss-migration-gaps.md)

Run `npx --no-install vitest run electron/bossConformance.test.ts`. No app launch or provider account is needed. Rust behavioural replay is pending a real domain implementation.

## Format

Read manifest.json as UTF-8. Its schema string `boss-v1` applies to every file in the ordered files array. Each file is a nonempty JSON array of scenarios with unique stable id, workspace (flat relative filename → text), brief (domain Brief with symbolic repo $repo) and ordered steps. Start with no sessions, a fresh private data directory and a separate temporary project containing exactly workspace. Replace $repo only in the live brief with the canonical project directory. Unset SYNOD_CHAT_URL and SYNOD_CONTEXT_TOKENS. Keep the working directory independent of the application data. Remove both temporary trees even on failure.

Each step represents one action. Other than stop these are Request discriminants in the contract. The harness also calls list after every step. Apply these conventions in order.

1. Optional staleEvidence seeds a deliberately inconsistent ACCEPT evidence value H("obsolete") in the synthetic session and final journal row, updating the checkpoint hash. No project change. Optional restart replaces the host using the same private data. Optional external is a map of prior user writes.
2. For ask use the scenario goal unless goal is supplied, and use brief.models. For lock merge optional override into the brief. For open use the current ID. For mutations use the latest persisted ID, version and digest unless requestVersion or digest overrides them. Include reply only when present. Stop calls the host cancellation method.
3. A call object requires **exactly one** provider invocation with the specified route and scripted output string. No call means zero invocations. Interview input is the goal object. Stage system text must include the installed boundary and stage. Stage input must carry the current revision and scoped files. Never fall back to a real provider.
4. Optional interrupt requests stop immediately after the named project file has been successfully replaced. The rename is real. This models an interrupted apply between writes, not a power failure.
5. Compare greeting or questions exactly. Prompt denotes a required stage handoff prompt and session with numeric usage. Other successful task requests return a session matching persisted state overlaid by the session assertions, including open-time recovery projections. $snapshot in evidence means the exact current revision. Error requires rejection in the category below. Stage, version and events describe **post-request persisted state**, even after failure. Events are the exact newly appended names in order. No stage denotes no saved task.
6. Writes is the ordered map of project replacements for this action, default empty. $boundary means the complete installed text, constructed from the original prefix, marker, ID and rendered template. Compare the entire project after every request including unrelated files. Replay additionally observes rename targets so an already-saved replacement cannot be rewritten unnoticed.
7. Check the actual digest against H of the complete live binding per contract. Compute expected snapshot independently from expected workspace contents at APPROVE and APPLY only, mapping missing leaves to null. Preserve prior snapshot across drift and interruption. Check session, list row, checkpoint, event order and sequence numbers. Expect prior AGENTS backup if present, PLAN journal after planning and one originals backup per APPLY_STARTED. Steps without events must leave application files byte-identical. These scenarios use short inline responses only.

Session IDs are generated UUIDs bound across steps. Validate UTC timestamps and compare across journal, list and session. Backup filenames can vary, but counts and original contents must match. Compare the live digest before abstracting any ID or path. Never substitute a placeholder for the digest or version. Missing optional fields mean absent, not null. Null in Files denotes absence. Preserve CR, LF, Unicode and object order. Fixture workspace names use flat ASCII components. Arrays and object insertion order matter, including proposal application order. A Rust adapter should retain ordered maps or parse ordered members and implement JS integer-key ordering. No platform path goes into the corpus.

### Independent manifest cases

- vectors contains input, exact compact JSON serialized text and SHA-256 in hex (digits and a–f) of that text. The two differently ordered candidate maps intentionally hash differently.
- boundary supplies a fixed id, scenario reference, generatedHash and digest. Use that scenario's brief literally with $repo and LF template and master prompt assets. Inherited instructions come from its workspace. LF conversion applies only to this reference vector.
- memory invokes fitContext with prefix, history made of one older string of olderCount ASCII x characters followed by recent, capacity and route. Each provider input must equal the next chunks length of x characters. Return compact JSON of summary per call. Compare exact history and usage. Repeat with the old string as the pinned prefix and recent alone. Require admission failure with no extra calls.

### Error categories

The host throws untyped exceptions. Categories are fixture-level names. Match the semantic reason rather than localized message text in other languages.

| Category | Meaning |
|---|---|
| interview | Missing or mismatched completed interview |
| path / missing | Forbidden path / absent read-only source |
| approval / stale | Boundary approval required / digest or version mismatch |
| closed / presence | Terminal task / editable existence changed before approval |
| json / scope | Malformed JSON / unapproved replacement |
| drift / conflict | Scoped source changed / recovery conflict |
| interrupted / recover | AbortError after replacement / recovery must resolve before cancel |
| unavailable | Requested transition unavailable, including mismatched evidence at ACCEPT |

## Coverage matrix

Numbers follow the Phase 01A request. References in the last column are existing tests in `electron/boss.test.ts` unless qualified. The new runner executes 15 scenario cases and three manifest cases. Existing coverage remains independent.

| IDs | Behaviour | Shared scenario or vector | Earlier evidence |
|---|---|---|---|
| 01–04 | Greeting, questions, route binding, stale interview | interview-binding, routed-edit | 55–63, 95–124 |
| 05–06 | Valid scope, prior instructions and undo | scope-and-undo, routed-edit | 64–84, 174–182 |
| 07–08 | Exact digest, version and replay | exact-approval, boundary, vectors | 64–76 |
| 09–10 | Protected paths and unapproved edits | scope-and-undo, reject-and-drift | 85–94, 146–162 |
| 11–12 | Changed and missing source | review-drift, new-path-drift, scope-and-undo | 163–173, 271–278 |
| 13–14 | Existing and new file proposals | routed-edit | 95–124, 195–227 |
| 15–18 | Invalid response, answer-only, identical file, manual prompt | reject-and-drift, manual-answer | 183–194, 271–278 |
| 19 | Explicit review before writing | routed-edit, review-drift | 95–124 |
| 20–21 | Interrupted multi-file apply and restart | resume | 195–227 |
| 22–23 | Preserve external and new files, restore matching originals | preserve-conflict, keep-created, restore | 228–242 |
| 24 | Cancellation and durable closed state | exact-approval, scope-and-undo | 243–247 |
| 25–26 | Successful verification, failure and blocked verdict | routed-edit, blocked-verdict, repair-budget | 95–135 |
| 27–28 | Two repairs and exhaustion | repair-budget | 125–135, including host rejection of invalid JSON despite claimed pass |
| 29 | Stale evidence with unchanged source, post-verify drift | obsolete-evidence, reject-and-drift | 271–278 covers earlier handoff drift only |
| 30–32 | Compaction, pinned admission and recent records | pinned-context | 249–263 |

Pinned context is a fixed input to admission and remains outside the returned history. The test checks that oversized pinned content blocks and only older content is sent for compaction. It does not assert semantic accuracy of a real model summary. Further existing tests cover checkpoint damage (141–145), changed governance (136–140), protected links (146–162), large receipts (264–270) and a loopback provider stub (279 onward).
