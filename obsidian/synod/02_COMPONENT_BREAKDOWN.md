---
tags:
  - react
  - components
  - ui
---
# 🧩 Component Breakdown

SYNOD's frontend is a highly modular React 19 application utilizing Tailwind CSS v4 for utility-based styling and Framer Motion for spring physics animations.

```mermaid
graph TD
    App[App.tsx] --> Sidebar
    App --> TitleBar[TitleBar.tsx]
    App --> Settings[SettingsModal.tsx]
    App --> Intake[TaskIntake.tsx]
    App --> Terminal[Terminal.tsx]
    App --> ModelPicker[ModelPicker.tsx]
    
    Settings --> WorkerPool[WorkerPool.tsx]
    WorkerPool --> ModelSelector[ModelSelector.tsx]
    ModelPicker --> ModelSelector
    
    Terminal --> XTerm(xterm.js)
```

## Core Components

### `App.tsx`
The central state coordinator.
- **Responsibilities**: 
  - Manages the `threads` object and `config` state.
  - Houses the global Toast notification engine for capturing `app-error` custom events.
  - Orchestrates layout interactions (sidebar toggle, terminal docking).

### `TaskIntake.tsx`
The powerhouse of the chat interface.
- **Responsibilities**:
  - Contains the primary `<textarea>` bound to `handleExecute`.
  - Implements the custom `ReactMarkdown` pipeline, wrapping `<execute>` tags into interactive `AGENT COMMAND` cards.
  - Utilizes `SyntaxHighlighter` for rendering code chunks with dynamic Expand/Collapse thresholds.
  - Manages the non-reactive `streamBuffer` ref to prevent text duplication bugs during SSE streaming.
  - Filters `@file` mentions efficiently using a `useMemo` dependency array against the workspace list.

### `TitleBar.tsx`
Platform-adaptive window header.
- **Responsibilities**:
  - Dynamically detects the OS via `window.electronAPI.platform`.
  - **Windows**: Renders sharp rectangular window controls aligned to the top-right, replicating native `win32` styling.
  - **macOS**: Renders traditional Apple traffic-light circles on the top-left.
  - Strictly isolates CSS `-webkit-app-region: drag` bounds to prevent blocking interactive buttons.

### `Terminal.tsx`
Dockable native terminal integration.
- **Responsibilities**:
  - Binds `node-pty` output streams to front-end `xterm.js` canvas instances.
  - Re-renders canvas buffers correctly on tab switches via `.refresh()`.
  - Allows double-click tab renaming and discrete "Copy All" / "Clear" actions.

### `SettingsModal.tsx` & `ModelPicker.tsx`
API credentials and Provider configurations.
- **Responsibilities**:
  - `WorkerPool.tsx` mounts API keys dynamically, masking them with `***` and preventing overwrite when blank.
  - `ModelSelector.tsx` fetches the `/models` endpoint live via IPC, cleanly falling back to a text-input field if the endpoint is inaccessible.

### `BootSequence.tsx`
Initial splash screen.
- **Responsibilities**:
  - Plays the 8-bit `SYNOD` text glitch animation.
  - Bypassed entirely if `localStorage.getItem('synod_skip_boot')` is true.