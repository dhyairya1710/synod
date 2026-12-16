# Conversation v1 contract

Phase 03A introduces a conversation-first domain (`packages/shared/conversation/` and `apps/electron/main/conversation*.ts`) alongside the existing [Boss workflow contract](boss-v1.md), [frontend runtime contract](frontend-runtime-v1.md), and [Rust execution runtime contract](rust-runtime-v1.md).

Ordinary chat messages flow directly to the configured conversation-capable provider with role-separated history and explicit capability boundaries. Ordinary conversation never creates workflows, forces questionnaires, runs background workers, or modifies repository files.

## Domain separation

| Concept | Purpose | Authority |
| --- | --- | --- |
| Conversation | Discuss a problem, compare ideas, or draft code. | Chat persists the transcript locally. It has no project access or execution tools. |
| Execution proposal | Describe candidate work or a proposed change. | Model text never grants permission. The legacy Boss proposal is a separate record. |
| Authorized workflow | Carry out work under explicit scope and approval. | Existing Boss sessions and Rust DAG runs keep their own permissions, state and lifecycle. |
| Review decision | Inspect evidence and decide whether to apply, accept or restore a change. | An explicit decision belongs to the relevant workflow and revision. Conversation does not issue it. |

## Shared frontend contract and message records

Use `useRuntime().conversation` and the [shared types](../../packages/shared/conversation/types.ts). Both `Runtime` and `IElectronAPI` declare this capability as optional. An older bridge can omit it. An incomplete bridge fails initialization. Show an unavailable state when it is absent.

| Method | Result and behavior |
| --- | --- |
| `list()` | Returns summaries in descending update order with ID, title, creation and update timestamps, and optional workspace. |
| `create(workspace?)` | Returns an empty conversation. The optional workspace string is a local label. Chat never opens it. |
| `get(id)` | Returns a summary plus ordered messages, including any active partial response. |
| `send({ conversationId, content, model, requestId })` | Resolves with the reconciled conversation on completion or stop. Use a fresh UUID per submission. Reuse the same ID only for retries of that submission. |
| `stop(id)` | Aborts and settles the active generation for this conversation. |
| `rename(id, title)` | Persists a nonblank title of up to 120 UTF-16 code units. |
| `remove(id)` | Prevents new submissions, settles any pending generation, then deletes the file. |
| `subscribe(listener)` | Returns an unsubscribe function. Call it when the view unmounts. |

A `ChatMessage` has a stable `id`, `conversationId`, `role` (user or assistant), `content`, ISO `createdAt` and `status` (complete, streaming, stopped or error). Subscribe before submitting. Route events by conversation ID even while switching threads.

- Upsert a `message` by ID. The first two records are the saved user text and a streaming assistant placeholder.
- Append a `delta` only to the matching active assistant message. The terminal `message` replaces that text in full. Non-streaming JSON replies have no deltas.
- Display an `error` against its conversation and optional message ID. Handle rejected promises too. Validation and initial write failures can reject before any event. Reload persisted state after write failures.
- After deleting a conversation, ignore outstanding results for its ID. A pending send can settle with its stopped snapshot before deletion finishes.

## Natural conversational behaviour

[The editable system instructions](../../packages/shared/conversation/prompt.ts) describe Boss as a technical collaborator. The host sends one direct request per new submission. No greeting detector, intent classifier, questionnaire, compactor, planner or worker runs. The first user message supplies the default title, with collapsed whitespace and a shortened preview.

`buildConversationPromptMessages` sends the system instruction, recent complete user and assistant pairs in chronological order, then the new user message. The default content budget is 96,000 UTF-16 code units. A new message can contain up to 65,536. The host omits stopped and failed exchanges and drops older pairs together. This budget is approximate for models that count tokens.

## Provider capabilities

[Route validation](../../packages/shared/conversation/capabilities.ts) and the [HTTP adapter](../../apps/electron/main/conversationProvider.ts) support named OpenAI-compatible Chat Completions models. Use `getProviderCapability(model)` to show unavailable routes before submission. The server determines which named models it serves.

| Route | Chat behavior |
| --- | --- |
| Named model such as `qwen2.5-coder:14b` | HTTP POST to `SYNOD_CHAT_URL`, defaulting to `http://127.0.0.1:11434/v1/chat/completions`. HTTPS and loopback HTTP are allowed. Redirects are rejected. |
| `@codex` | Unavailable. The legacy CLI invocation has no verified conversation-only guarantee here. |
| Other `@` routes, `manual`, `local` and workflow handoff or CLI aliases | Unavailable. Chat never falls back to a workflow, executable or clipboard. |

The host uses the optional `SYNOD_CHAT_KEY` only in the authorization header. The renderer cannot set credentials, endpoint, roles or tools through send. Requests contain the chosen model, messages, streaming preference and a response token limit of at most 4,096. Workspace metadata, repository files, environment variables and historical workflow state are excluded. **The configured server receives user-entered text and relevant history.** Avoid pasting credentials. Changing servers can transmit the retained history to the newly configured server.

Streaming is requested by default. Set `SYNOD_CHAT_STREAM=0` in the desktop environment for servers requiring non-streaming JSON. A JSON reply also works when a server ignores the streaming preference. There is no automatic retry. The adapter accepts one JSON payload per SSE data line and decodes split UTF-8. A successful stream requires text plus a stop finish reason or `[DONE]`. Premature EOF, malformed data, unsupported tool calls and truncated completions report errors. The limits are 120 seconds, 4 MiB of received body data, 32,768 SSE data lines and 500,000 response code units. Authentication, connection and timeout diagnostics omit server error bodies.

## Streaming and cancellation lifecycle

[ConversationHost](../../apps/electron/main/conversationHost.ts) reserves one generation per conversation. Each generation has an independent abort controller and identity. The host saves the user message, assistant placeholder and request ID together before invoking the provider. A concurrent duplicate joins the same operation. A persisted duplicate returns current history without another call. An unrelated submission to a busy thread rejects. Request IDs are scoped to one conversation, use up to 128 letters, digits, dots, underscores, colons or hyphens, and remain reserved after errors and stops.

Stop preserves the accumulated text and rejects late chunks. A provider failure saves partial text with error status, emits the final message and diagnostic, and rejects the send. A required final write failure reports a persistence error and emits no successful completion. Once a result is being committed, a late stop cannot undo the decision. Deletion blocks new sends until the active generation settles and the store finishes removal.

## Storage format and Rust migration path

[ConversationStore](../../apps/electron/main/conversationStore.ts) writes one plaintext file at `<userData>/conversations/<uuid>.json`. The legacy `<userData>/boss/` and Rust database are separate. The v1 record contains the public conversation fields plus `schemaVersion: 1` and `processedRequestIds`, one ID per exchange. A new record looks like this.

```json
{
  "schemaVersion": 1,
  "id": "11111111-1111-4111-8111-111111111111",
  "title": "New conversation",
  "createdAt": "2026-12-14T00:00:00.000Z",
  "updatedAt": "2026-12-14T00:00:00.000Z",
  "messages": [],
  "processedRequestIds": []
}
```

The first desktop chat access requests Electron's single-instance lock for the app profile. A competing instance fails closed. One host queues operations per ID. It flushes a unique sibling temporary file before atomic rename. Local storage limits each file to 16 MiB, 500 turns and 2,000,000 message code units. Admission reserves space for the maximum reply. Start a new conversation when a limit is reached.

The host attempts a checkpoint on the first chunk and at most once per 500 ms while more chunks arrive. Only one checkpoint can be outstanding. Normal stop and completion require a final write. After an unclean shutdown a streaming record reads as stopped with its last saved partial text. Unflushed text may be lost. Invalid records are skipped by listing and rejected on direct read without repair or replacement. Deletion removes the local file and cannot recall content sent to a provider.

A future Rust importer should validate the schema version, preserve message order, IDs, timestamps, statuses and request keys, and commit each conversation transactionally. Verify imported records before switching readers. Retain source files until migration is verified. No Rust schema changes are required today.

## Transport, legacy coexistence and demo mode

[Preload](../../apps/electron/preload/preload.ts) binds seven fixed `synod:conversation-` invoke channels for list, create, get, send, stop, rename and remove. [Main](../../apps/electron/main/main.ts) checks the owning main frame, entry document, renderer generation and [arguments](../../apps/electron/main/validation.ts). The event channel is `synod:conversation-event`. Reload detaches forwarding and aborts pending chat work before the next renderer proceeds.

The legacy Boss interview, sessions, workflow IPC and Rust DAG remain available independently. Explicit demo mode uses [in-memory preview data](../../packages/demo/adapters/demoConversation.ts) labeled Demo preview. It contacts no server and resets on reload. Ordinary browser production mode remains unavailable without a real transport.

## Native Rust service

Phase 04C implements the [conversation domain](../../engine/crates/synod-conversation/src/lib.rs) and [authenticated conversation HTTP API](conversation-http-v1.md). The service can run without a workspace. It is independent of Electron, HTTP server routing, workflow state, terminals and repository operations. Phase 04D exposes it through the [React conversation workspace](frontend-runtime-v1.md#browser-conversations).

### Storage and recovery

The native store uses the workspace's bundled SQLite library in a **separate plaintext database**. The path is `synod/chat-v1/conversations.sqlite3` beneath the following user data directory.

| System | Base directory |
| --- | --- |
| Windows | `%LOCALAPPDATA%` |
| macOS | `~/Library/Application Support` |
| Other Unix | Absolute `$XDG_DATA_HOME`, otherwise `~/.local/share` |

The service opens storage lazily, rejects missing or relative data roots and refuses a data directory under the launch directory. Keep the user data directory private. The service never reads or imports Electron files and does not open the workflow database. A migration would require explicit consent, validation, backups and a policy for missing historical model bindings. No automatic migration occurs.

SQLite schema version 1 stores each thread as a single JSON blob with `version`, `summary`, `messages` and `requests`. Request entries contain a key, model and optional public error code. The same array index identifies the immutable user/assistant pair, binding content and model without duplicating text. The host validates role order, identities, uniqueness, timestamps, statuses and size bounds. Bad records are omitted from listing and rejected on read. A new record never replaces an existing row. Limits match the Electron turn, history, message and record limits above, with a further limit of 512 threads per profile.

One profile owner holds SQLite exclusive locking mode until the connection closes. Another process receives `store_busy` and may try after ownership is released. Disk operations are serialized on blocking workers. Model calls run independently outside the storage critical section. A single full-synchronous SQLite write commits the user message, request binding and streaming placeholder together before any provider call. The first delta schedules a checkpoint, subsequent checkpoints are spaced at least 500 ms apart. The final write merges the latest title and checks the assistant ID before publishing. A streaming row with no live generation is reconciled to stopped on access. A failed final save cannot emit success. A concurrent delete removes the row under the same serialization and cancels the job. Final writes use UPDATE only.

### Provider and compatibility

The native provider uses the same environment variables, default loopback endpoint and named-model rules as Electron. It uses HTTP/1 with native certificate verification, disables proxies, redirects and retries, rejects URL credentials and fragments, and pins plain HTTP localhost to IPv4 loopback. Local servers can run without a key. Without an explicit URL the default is used and reachability remains unknown until actual traffic. Invalid endpoint configuration blocks new submissions before admission. Native TLS on Linux requires the system OpenSSL build prerequisites. Use a trusted provider because the conversation text and selected history are sent to it.

The [system instruction](../../engine/crates/synod-conversation/src/system.txt) mirrors the TypeScript prompt. A cross-contract test checks its text and uses [the same conversation examples](../../tests/fixtures/conversation-v1/turns.json) as the Electron lifecycle suite. Both sides count UTF-16 code units. Rust preserves complete recent pairs and drops stopped or failed exchanges. Neither model text nor a workspace label grants project access.

Deliberate differences include strict conflict detection for reused request IDs, rejoining live turns by snapshot, a terminal message return from the streaming helper, and typed failure codes. An upstream JSON reply can produce one text delta before the terminal snapshot. The provider accepts a single choice and one JSON payload per SSE data line. The Rust owner survives a browser disconnect. Closing a browser never implies cancellation. See [stream recovery](conversation-http-v1.md#stream-contract) and [resource bounds](conversation-http-v1.md#resource-limits).

## Future tools

Introduce structured tool requests as separate, versioned records linked by conversation and message ID. A separate trusted permission decision must authorize each transition to work. Link any resulting workflow and reviewed revision explicitly. Never parse assistant prose as authority to execute, inspect a repository, apply changes or publish a result.
