# Conversation v1 contract

Phase 03A introduces a conversation-first domain (`src/conversation/` and `electron/conversation*.ts`) alongside the existing [Boss workflow contract](boss-v1.md), [frontend runtime contract](frontend-runtime-v1.md), and [Rust execution runtime contract](rust-runtime-v1.md).

Ordinary chat messages flow directly to the configured conversation-capable provider with role-separated history and explicit capability boundaries. Ordinary conversation never creates workflows, forces questionnaires, runs background workers, or modifies repository files.

## Domain separation

| Concept | Purpose | Authority |
| --- | --- | --- |
| Conversation | Discuss a problem, compare ideas, or draft code. | Chat persists the transcript locally. It has no project access or execution tools. |
| Execution proposal | Describe candidate work or a proposed change. | Model text never grants permission. The legacy Boss proposal is a separate record. |
| Authorized workflow | Carry out work under explicit scope and approval. | Existing Boss sessions and Rust DAG runs keep their own permissions, state and lifecycle. |
| Review decision | Inspect evidence and decide whether to apply, accept or restore a change. | An explicit decision belongs to the relevant workflow and revision. Conversation does not issue it. |

## Shared frontend contract and message records

Use `useRuntime().conversation` and the [shared types](../../src/conversation/types.ts). Both `Runtime` and `IElectronAPI` declare this capability as optional. An older bridge can omit it. An incomplete bridge fails initialization. Show an unavailable state when it is absent.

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

[The editable system instructions](../../src/conversation/prompt.ts) describe Boss as a technical collaborator. The host sends one direct request per new submission. No greeting detector, intent classifier, questionnaire, compactor, planner or worker runs. The first user message supplies the default title, with collapsed whitespace and a shortened preview.

`buildConversationPromptMessages` sends the system instruction, recent complete user and assistant pairs in chronological order, then the new user message. The default content budget is 96,000 UTF-16 code units. A new message can contain up to 65,536. The host omits stopped and failed exchanges and drops older pairs together. This budget is approximate for models that count tokens.

## Provider capabilities

[Route validation](../../src/conversation/capabilities.ts) and the [HTTP adapter](../../electron/conversationProvider.ts) support named OpenAI-compatible Chat Completions models. Use `getProviderCapability(model)` to show unavailable routes before submission. The server determines which named models it serves.

| Route | Chat behavior |
| --- | --- |
| Named model such as `qwen2.5-coder:14b` | HTTP POST to `SYNOD_CHAT_URL`, defaulting to `http://127.0.0.1:11434/v1/chat/completions`. HTTPS and loopback HTTP are allowed. Redirects are rejected. |
| `@codex` | Unavailable. The legacy CLI invocation has no verified conversation-only guarantee here. |
| Other `@` routes, `manual`, `local` and workflow handoff or CLI aliases | Unavailable. Chat never falls back to a workflow, executable or clipboard. |

The host uses the optional `SYNOD_CHAT_KEY` only in the authorization header. The renderer cannot set credentials, endpoint, roles or tools through send. Requests contain the chosen model, messages, streaming preference and a response token limit of at most 4,096. Workspace metadata, repository files, environment variables and historical workflow state are excluded. **The configured server receives user-entered text and relevant history.** Avoid pasting credentials. Changing servers can transmit the retained history to the newly configured server.

Streaming is requested by default. Set `SYNOD_CHAT_STREAM=0` in the desktop environment for servers requiring non-streaming JSON. A JSON reply also works when a server ignores the streaming preference. There is no automatic retry. The adapter accepts one JSON payload per SSE data line and decodes split UTF-8. A successful stream requires text plus a stop finish reason or `[DONE]`. Premature EOF, malformed data, unsupported tool calls and truncated completions report errors. The limits are 120 seconds, 4 MiB of received body data, 32,768 SSE data lines and 500,000 response code units. Authentication, connection and timeout diagnostics omit server error bodies.

## Streaming and cancellation lifecycle

[ConversationHost](../../electron/conversationHost.ts) reserves one generation per conversation. Each generation has an independent abort controller and identity. The host saves the user message, assistant placeholder and request ID together before invoking the provider. A concurrent duplicate joins the same operation. A persisted duplicate returns current history without another call. An unrelated submission to a busy thread rejects. Request IDs are scoped to one conversation, use up to 128 letters, digits, dots, underscores, colons or hyphens, and remain reserved after errors and stops.

Stop preserves the accumulated text and rejects late chunks. A provider failure saves partial text with error status, emits the final message and diagnostic, and rejects the send. A required final write failure reports a persistence error and emits no successful completion. Once a result is being committed, a late stop cannot undo the decision. Deletion blocks new sends until the active generation settles and the store finishes removal.

## Storage format and Rust migration path

[ConversationStore](../../electron/conversationStore.ts) writes one plaintext file at `<userData>/conversations/<uuid>.json`. The legacy `<userData>/boss/` and Rust database are separate. The v1 record contains the public conversation fields plus `schemaVersion: 1` and `processedRequestIds`, one ID per exchange. A new record looks like this.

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

[Preload](../../electron/preload.ts) binds seven fixed `synod:conversation-` invoke channels for list, create, get, send, stop, rename and remove. [Main](../../electron/main.ts) checks the owning main frame, entry document, renderer generation and [arguments](../../electron/validation.ts). The event channel is `synod:conversation-event`. Reload detaches forwarding and aborts pending chat work before the next renderer proceeds.

The legacy Boss interview, sessions, workflow IPC and Rust DAG remain available independently. Explicit demo mode uses [in-memory preview data](../../src/conversation/demoAdapter.ts) labeled Demo preview. It contacts no server and resets on reload. Ordinary browser production mode remains unavailable without a real transport.

## Future tools

Introduce structured tool requests as separate, versioned records linked by conversation and message ID. A separate trusted permission decision must authorize each transition to work. Link any resulting workflow and reviewed revision explicitly. Never parse assistant prose as authority to execute, inspect a repository, apply changes or publish a result.
