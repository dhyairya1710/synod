---
tags:
  - architecture
  - entrypoint
  - pitch
---
# 🚀 SYNOD: Multi-Agent Desktop Orchestrator

> **"Your unified, zero-cloud dependency command center for AI-driven software engineering."**

Welcome to the **SYNOD Architecture Vault**. This repository documents the entire frontend UI layer, IPC bridge, backend Electron host processes, and AI routing mechanisms.

## 🧭 Vault Navigation

- [[01_ARCHITECTURE_OVERVIEW]] — High-level structural diagrams and data persistence flows.
- [[02_COMPONENT_BREAKDOWN]] — Deep-dive into the React UI components (`App.tsx`, `TaskIntake.tsx`, `Terminal.tsx`, etc.).
- [[03_AI_ROUTING_AND_EXECUTION_ENGINE]] — Understand the "Boss AI" dispatching logic and Secure vs. Full Auto execution modes.
- [[04_PITCH_DECK_SLIDES]] — Structured slide content for stakeholder presentations.
- [[05_GRAPH_VIEW_MAP]] — Interactive mapping of file dependencies and IPC channels.

---

### 💡 Core Value Proposition
SYNOD isn't just a chat wrapper; it's a **native desktop workspace** that bridges the gap between conversational AI and your actual file system. 
1. **Local + Cloud Hybrid**: Execute tasks locally via `Ollama` while seamlessly delegating complex reasoning to `Claude 3.7` or `GPT-4o`—all within the exact same conversation thread.
2. **Native Execution**: Agents don't just output code; they emit shell commands wrapped in `<execute>` tags. SYNOD intercepts these and feeds them directly into an integrated `node-pty` terminal instance.
3. **Unmatched Security**: Zero cloud telemetry. API keys are natively masked and saved using Electron's `safeStorage` (DPAPI). Workspace bound terminals ensure agents cannot execute commands outside of their designated project sandbox.