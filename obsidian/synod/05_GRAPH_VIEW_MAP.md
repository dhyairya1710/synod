---
tags:
  - architecture
  - map
  - relationships
---
# 🗺️ Graph View Map

Below is a relational map showing the dependency boundaries of the SYNOD codebase. This syntax is designed to render naturally inside Obsidian's Graph View.

## Core Processes
[[01_ARCHITECTURE_OVERVIEW]]
- `electron/main.ts` --> `safeStorage`
- `electron/main.ts` --> `node-pty`
- `electron/main.ts` --> `fs/promises`
- `electron/preload.ts` --> `ipcRenderer`

## User Interface React Tree
[[02_COMPONENT_BREAKDOWN]]
- `src/main.tsx` --> `src/App.tsx`
- `src/App.tsx` --> `src/components/TaskIntake.tsx`
- `src/App.tsx` --> `src/components/Terminal.tsx`
- `src/App.tsx` --> `src/components/SettingsModal.tsx`
- `src/App.tsx` --> `src/components/TitleBar.tsx`
- `src/components/SettingsModal.tsx` --> `src/components/WorkerPool.tsx`

## Routing & Logic
[[03_AI_ROUTING_AND_EXECUTION_ENGINE]]
- `src/components/TaskIntake.tsx` --> `src/utils/routing.ts`
- `electron/main.ts` --> `src/utils/payload.ts`

## IPC Channels
- **`stream-tool`**: Asynchronous streaming bridge between `main.ts` and `TaskIntake.tsx`.
- **`cancel-stream`**: Abort trigger mapped to the "Stop Generation" action.
- **`terminal-on-data`**: Pipe funneling `node-pty` stdout into `Terminal.tsx`.
- **`get-provider-models`**: Cached HTTP fetch mapped into `WorkerPool.tsx`.
- **`save-threads`**: Debounced persistence layer synced to `synod-threads.json`.