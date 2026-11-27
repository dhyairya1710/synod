---
tags:
  - architecture
  - electron
  - ipc
  - data-flow
---
# 🏗️ Architecture Overview

SYNOD leverages a modern Electron architecture utilizing **React 19**, **TailwindCSS v4**, and **Vite**, communicating synchronously and asynchronously with a Node.js main process.

## 🔄 Component Communication Flow

```mermaid
sequenceDiagram
    participant React as Frontend (React 19)
    participant Bridge as Preload IPC (contextBridge)
    participant Main as Electron Main Process
    participant APIs as External AI APIs / Local Binaries
    participant PTY as node-pty Terminal

    React->>Bridge: executeCloudTool(prompt, history)
    Bridge->>Main: IPC 'execute-cloud-tool'
    activate Main
    Main->>APIs: fetch() or spawn()
    APIs-->>Main: SSE Chunk Stream
    Main-->>Bridge: IPC 'stream-chunk' (Buffered)
    Bridge-->>React: onUpdateMessages()
    deactivate Main
    
    React->>Bridge: createTerminal(id, cwd)
    Bridge->>Main: IPC 'terminal-create'
    Main->>PTY: spawn(shell, { cwd: projectPath })
    PTY-->>Main: pty.onData()
    Main-->>Bridge: IPC 'terminal-on-data'
    Bridge-->>React: xterm.write()
```

## 💾 Data Persistence Strategy

SYNOD writes zero state to remote servers. All configurations and chat histories are bound exclusively to the local filesystem inside `app.getPath('userData')`.

1. **`synod-config.json`**: Stores API keys, theme settings, autonomy modes, and custom provider objects.
2. **`synod-threads.json`**: Stores the complete chat history, including system execution logs and attached `@file` contexts.
3. **`safeStorage` DPAPI Encryption**: If available on the OS, Electron's `safeStorage` module encrypts the JSON structures before writing to disk, ensuring raw API keys (OpenAI, Anthropic, Gemini) are cryptographically secured against unauthorized file inspection.
4. **Debounced Writes**: To prevent I/O choking during high-speed SSE streaming, `saveThreads` events are wrapped in a 500ms debounce loop inside `App.tsx`.

## ⚙️ Performance Optimizations

- **Hardware Acceleration**: Explicitly appends `enable-gpu-rasterization` and `enable-zero-copy` command line switches.
- **Glass Panel Compositing**: Uses CSS `will-change: transform, opacity; transform: translateZ(0);` to offload blur filter calculations to the GPU.
- **Memory Throttling**: Limits `scanDirectory` depth to 3 levels and 1,000 files to prevent unbounded filesystem crawling loops.