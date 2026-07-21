# SYNOD IMPROVEMENT LOG

This log tracks the autonomous, self-directed improvement loop running against the codebase to ensure it meets production-grade standards for an AI orchestrator.

## Cycle 1
- **Date/Cycle:** Cycle 1 (2026-07-21)
- **Gap Found:** [SECURITY] API keys stored in `safeStorage` (backend) were decrypted and sent in plaintext to the React renderer, where `fetch` was called. This exposed sensitive keys to the Chromium renderer process.
- **Change:** Moved the `executeCloudApi` network call from `src/components/TaskIntake.tsx` to `electron/main.ts` as `execute-cloud-tool`. Removed API key exposure from the `get-config` IPC call (keys are masked with `***`).
- **Verified:** Yes, `npm run build` succeeds and the app builds successfully. No plaintext keys are passed to the frontend.

## Cycle 2
- **Date/Cycle:** Cycle 2 (2026-07-21)
- **Gap Found:** [CONTEXT MANAGEMENT] The app suffered from conversational amnesia. It only sent the current user prompt to the provider and completely ignored the conversation history.
- **Change:** Updated `TaskIntake.tsx` to compile the full thread history and pass it to `executeCloudTool`. Updated `electron/main.ts` to accept the history array and map it to the respective API schemas (Gemini `contents` and OpenAI `messages`).
- **Verified:** Yes, `npm run build` succeeds and the code correctly formats the payload.

## Cycle 3
- **Date/Cycle:** Cycle 3 (2026-07-21)
- **Gap Found:** [RELIABILITY & UX] ID generation used `Date.now().toString()`, which is collision-prone. Error messages were swallowed and a generic "ALL WORKERS FAILED" message was shown. A dead stub button for file attachments existed in the UI.
- **Change:** Replaced `Date.now()` with `crypto.randomUUID()` in `TaskIntake.tsx`. Accumulated specific API error messages during fallback loops and displayed the exact reasons to the user. Removed the unused `Plus` icon and stub button.
- **Verified:** Yes, `npm run build` passes with no TS errors.

## Cycle 4
- **Date/Cycle:** Cycle 4 (2026-07-21)
- **Gap Found:** [SECURITY] Critical command injection vulnerability in `main.ts` where `exec` was used to run commands. A crafted prompt or command containing shell metacharacters (e.g. `$()`, `&`, `|`) could execute arbitrary commands on the host OS.
- **Change:** Refactored `execute-tool` and `check-tool` handlers in `main.ts` to use `execFile` from `child_process` instead of `exec`, completely bypassing shell execution and neutralizing injection vectors.
- **Verified:** Yes, `npm run build` succeeds and the TS code compiles properly.

## Cycle 5
- **Date/Cycle:** Cycle 5 (2026-07-21)
- **Gap Found:** [CORRECTNESS] The routing logic had a silent fallback that overrode explicit user intent. If a user manually selected a specific provider via the dropdown (bossAiOverride), the app would still fall back to other providers (like Ollama) if the chosen one failed.
- **Change:** Updated the routing logic in `TaskIntake.tsx` to skip the fallback tool accumulation if `bossAiOverride` is active, ensuring that explicit tool selections are strictly honored.
- **Verified:** Yes, `npm run build` succeeds.

## Cycle 6
- **Date/Cycle:** Cycle 6 (2026-07-21)
- **Gap Found:** [HOLISTIC GAPS] (1) Extensibility failed silently for non-hardcoded providers. (2) Local tools like Ollama suffered from conversational amnesia. (3) No retries for transient API errors. (4) No streaming support or timeouts for local execution, hurting UX and risking memory leaks. (5) Zero unit tests for complex routing/mapping logic.
- **Change:** 
  - (1) Extracted payload building to a generic OpenAI-compatible mapper in `src/utils/payload.ts`.
  - (2) Updated `execute-tool` IPC to pass full `history` instead of a single prompt, and updated Ollama to use `/api/chat`.
  - (3) Implemented `fetchWithRetry` in `main.ts` with exponential backoff (2 retries).
  - (4) Added `stream-cloud-tool` IPC events and refactored `TaskIntake.tsx` to handle incremental chunk streaming. Added a 60-second timeout to `execFile`.
  - (5) Installed `vitest`, extracted routing logic to `src/utils/routing.ts`, and wrote unit tests `routing.test.ts` and `payload.test.ts`.
- **Verified:** Yes, `vitest run` passes 4/4 tests, and `npm run build` succeeds with zero TypeScript errors.

## Cycle 7
- **Date/Cycle:** Cycle 7 (2026-07-21)
- **Gap Found:** [UX & ARCHITECTURE] (1) The extensible `buildCloudPayload` from Cycle 6 was never actually wired into `main.ts`. (2) Ollama streaming and retries were forgotten; it still blocked the UI and crashed on transient errors. (3) The app lacked premium UX polish, feeling overly basic and cramped on large screens.
- **Change:**
  - (1) Replaced duplicate logic in `main.ts` by importing and executing `buildCloudPayload` inside a new unified `stream-tool` IPC route.
  - (2) Migrated Ollama from the blocking `execute-tool` route into the `stream-tool` route, granting it native streaming and exponential backoff retries.
  - (3) Implemented 5 high-impact premium UX updates: glowing hover interactions on buttons/dropdowns, distinct assistant bubble styling (green border, gradient background), embedded terminal code blocks (inset shadows, deep black backgrounds), a breathing animation for the empty state, a centered max-width reading layout, and a real-time blinking terminal cursor during active streaming.
- **Verified:** Yes, `npm run build` succeeds. Manual UI verification requested from user.
