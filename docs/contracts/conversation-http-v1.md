# Native conversation HTTP API v1

Phase 04C adds a [Rust domain service](../../engine/crates/synod-conversation/src/lib.rs) and authenticated [HTTP routes](../../engine/crates/synod-web/src/conversations.rs). Phase 04D integrates the [browser adapter](../../apps/web/src/adapters/webConversation.ts) with the shared React chat workspace.

## Authority and scope

All paths below are relative to `/api/v1`. Use the same origin, exact listener Host and session bearer as metadata reads. Every supplied Origin must match, and POST, PATCH and DELETE require Origin. Query strings are rejected. Only JSON routes accept bodies. Use a single `Content-Type: application/json`, optionally with a charset, and no Content-Encoding. IDs are hyphenated UUIDs. The route supplies the conversation ID. JSON bodies reject unknown fields. The optional workspace is an opaque label. No operation reads the supplied path, invokes a workflow, launches a command or treats text as a permission.

Anyone authenticated to this local service can access **all** conversations in the Rust profile, across launch directories. This includes deleting them and sending text to the configured provider. Treat the browser session and profile as private. This is a single-user service. It has no per-project isolation. Secrets belong in the server environment. The browser cannot set an endpoint, key, system instruction, history, role or tool list.

## Request and response shapes

| Method and path | Body and maximum bytes | Success |
| --- | --- | --- |
| GET `/conversations` | None | 200, array of summaries, most recently updated first |
| POST `/conversations` | `{}` or `{"workspace":"optional label"}`, 32 KiB | 201, empty conversation |
| GET `/conversations/{id}` | None | 200, conversation including any active partial reply |
| PATCH `/conversations/{id}` | `{"title":"Design notes"}`, 2 KiB | 200, updated summary |
| DELETE `/conversations/{id}` | None | 204 after deletion and cancellation |
| POST `/conversations/{id}/messages` | `{"requestId":"turn-1","model":"org/model:tag","content":"Hello"}`, 400 KiB | 200, fetch-compatible SSE |
| POST `/conversations/{id}/stop` | `{"messageId":"<assistant UUID>"}`, `{}` or no body, 1 KiB | 204 after settlement |

A summary contains `id`, `title`, `createdAt`, `updatedAt` and optional `workspace`. Timestamps are UTC RFC 3339 strings. A conversation adds chronological `messages`. A message contains `id`, `conversationId`, `role`, `content`, `createdAt` and `status`. The [shared types](../../packages/shared/conversation/types.ts) describe the same public records. Internal request bindings never appear in them.

Use a different request ID for each intentional submission. One to 128 ASCII letters, digits, underscores, dots, colons and hyphens are accepted. The key is scoped to the conversation. Reusing it requires exactly the original content and the same trimmed model. A matching live duplicate joins from a snapshot of that turn. A settled duplicate replays the two saved messages and any failure. Neither dispatches again. A conflict returns 409 even after restart. Reservation survives errors, cancellation and crashes. An explicit new ID can cause a second charge. Never silently retry a submission.

The assistant UUID identifies the generation. Prefer targeted stop to prevent a stale button from cancelling a newer turn. A mismatched target returns 409. An untargeted stop affects the current generation. An already settled matching reply remains unchanged. The reply status records which operation won. A stop cannot recall provider input or confirm remote cancellation.

## Stream contract

Read `text/event-stream` incrementally with fetch. Each event has one UTF-8 JSON `data:` line and a blank line. The stream starts with the persisted user message and assistant placeholder. Upsert messages by ID, append matching deltas and replace the assistant text with the authoritative terminal record. A terminal message can also arrive without any deltas. A typical sequence follows.

```text
data: {"type":"message","message":{"id":"bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb","conversationId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"user","content":"Hi","createdAt":"2026-12-15T04:00:00Z","status":"complete"}}

data: {"type":"message","message":{"id":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","conversationId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"assistant","content":"","createdAt":"2026-12-15T04:00:00Z","status":"streaming"}}

data: {"type":"delta","conversationId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","messageId":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","text":"Hello"}

data: {"type":"message","message":{"id":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","conversationId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","role":"assistant","content":"Hello","createdAt":"2026-12-15T04:00:00Z","status":"complete"}}

```

Terminal statuses are `complete`, `stopped` and `error`. Provider failure produces the persisted error-status message followed by an error event. If the final write fails, only an error event is sent. Deletion can end an active feed with `not_found`. For example, an interrupted upstream response emits the following error.

```text
data: {"type":"error","conversationId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa","messageId":"cccccccc-cccc-4ccc-8ccc-cccccccccccc","code":"interrupted","message":"The model request may have reached the provider. Check the saved reply before sending again."}

```

A disconnected browser detaches its observer. The server continues the generation to its deadline. Reconcile with GET or rejoin using the exact original submission and request ID. An incomplete stream cannot confirm success. After restarting the server use a fresh launch link. In-progress replies recover as stopped with their last checkpoint.

## Failure semantics

Before streaming, errors use `{"error":{"code":"request_conflict"}}`. The [web guard](web-runtime-v1.md#api-v1) also applies.

| Status | Conversation codes |
| --- | --- |
| 400 | `invalid_json`, `invalid_input`, `unsupported_model` |
| 404 | `not_found`, `unknown_api` |
| 405 | `method_not_allowed` |
| 409 | `store_busy`, `generation_busy`, `generation_mismatch`, `request_conflict` |
| 413 | `body_too_large`, `body_not_allowed`, `conversation_full` |
| 415 | `expected_json` |
| 429 | `capacity` |
| 500 | `storage`, `corrupt_record` |
| 503 | `provider_configuration`, `shutting_down` |

After HTTP 200 the stream carries outcomes. Provider HTTP rejection uses `provider_authentication`, `provider_rate_limited`, `provider_unavailable` or `provider_rejected`. Connection establishment failures also use `provider_unavailable`. A timeout or lost request before a response can leave delivery uncertain (`delivery_unknown`). A broken body or truncated answer uses `interrupted`. Neither guarantees that the provider stopped. Invalid, oversized or tool-bearing output uses `invalid_response`, `response_too_large` or `unsupported_tool`. The local server never follows redirects, retries the model call or forwards provider error bodies.

## Browser integration

The following describes the server-owned helper at `window.synodWeb.conversations`. The [browser session](frontend-runtime-v1.md#browser-conversations) wraps this helper in the existing ConversationAPI.

```ts
interface ConversationTransport {
  list(): Promise<ConversationSummary[]>
  create(workspace?: string): Promise<Conversation>
  get(id: string): Promise<Conversation>
  rename(id: string, title: string): Promise<ConversationSummary>
  remove(id: string): Promise<void>
  stop(id: string, messageId?: string): Promise<void>
  send(input: SendMessageInput, listener: (event: ConversationEvent) => void): Promise<ChatMessage>
}
```

Feature-detect the helper and check `read('capabilities')`. Check the server version and each received shape. Route events to subscribers by conversation and message ID. Provide a stable request ID, keep user drafts until admission, and reconcile via GET on completion or interruption. Adapt the terminal message to the existing send result by returning the retrieved conversation. The helper rejects on error events and exposes only a public code. Keep pending, failed, stopped and disconnected states distinct. Never substitute demo services, expose authorization headers or infer a project permission from a capability.

## Model connection check

Authenticated same-origin POST `/api/v1/preferences/chat-model/check` takes only `{"model":"<id>"}` or an empty ID to list suggestions. The body limit is 256 bytes. It never saves, generates text or accepts a URL, headers or credentials from the browser. The host replaces the configured `/chat/completions` suffix with `/models` and performs a GET. For custom paths it only sends HEAD. Queries are removed and redirects are disabled. The default checks the Ollama-compatible listener at 127.0.0.1 on port 11434. The deadline is three seconds and the metadata limit is 256 KiB.

Version 1 returns `{version,status,models}`. The first 100 distinct supported IDs are offered for selection. `available` means the exact ID was listed, `missing` means absent from a complete listing, and `reachable` means a response arrived without confirming an ID. Other statuses are `authentication`, `configuration` and `unreachable`. Only a completed chat proves generation. No provider body or credentials are forwarded.

## Model preference

Phase 04D adds a separate optional helper. `window.synodWeb.chatModel.get()` uses GET `/api/v1/preferences/chat-model`. `window.synodWeb.chatModel.set(model: string)` uses PUT on that path with a JSON body such as `{"model":"org/model:tag"}` limited to 256 bytes. Both return HTTP 200 with `{"model":"org/model:tag"}`. An empty string clears the selection and is also the default. The same bearer and Host checks apply. PUT requires exact Origin. This endpoint accepts no other fields.

The preference contains only the named model ID. The Rust web host atomically replaces `synod/web-v1/chat-model` beneath the same user data base as [conversation storage](conversation-v1.md#storage-and-recovery). It survives a change of listener port. A compatible older chat helper without this extension uses an in-memory selection for the tab. The browser stores no credentials or conversation database. Model selection never tests a provider or grants permissions.

## Resource limits

The service allows four simultaneous generations and one per conversation. Twelve SSE observers may hold connections. Each live turn has a bounded 64-event broadcast buffer. A lagging observer skips further deltas after a gap and receives the terminal snapshot. Ordinary connections retain their 15-second deadline, including request upload and admission. Only accepted message streams get another 135 seconds. The provider deadline is 120 seconds. The helper allows 150 seconds for a send. Server shutdown closes admissions, signals each job and waits up to five seconds for settlement before the usual connection drain. A forced exit can lose changes after the last checkpoint.
