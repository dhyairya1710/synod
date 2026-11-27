---
tags:
  - routing
  - ai
  - logic
---
# 🧠 AI Routing and Execution Engine

SYNOD implements a "Boss AI" dispatch pattern that evaluates the complexity of user prompts and intelligently routes them to specialized LLM models, all running securely over local IPC.

## Routing Logic (`determineToolsToTry`)

Located in `src/utils/routing.ts`, the router processes the prompt against a series of heuristic regex maps:
1. **Code Intent**: Identifies programming languages, "bug", "refactor", "error", or "script". Routes to models tagged with `code` specialty (e.g., Anthropic Claude 3.7 or OpenAI GPT-4o).
2. **Writing Intent**: Identifies "draft", "email", "document", "summarize". Routes to `writing` models (e.g., Gemini 1.5 Flash).
3. **Local/Private Execution**: If the user explicitly asks for "local", "private", "offline", or if the machine loses internet connectivity, the router falls back to the `ollama` configuration.

## Execution Modes

SYNOD enforces a strict isolation boundary between the LLM inference generation and local system execution.

### 🛡️ Secure Mode (Ask)
The default configuration. When an agent returns a block formatted as `<execute>npm run build</execute>`:
1. The custom markdown parser strips the tag.
2. It renders an `AGENT COMMAND` card in the chat history.
3. The command is paused. The user can edit the string and must explicitly click "APPROVE & RUN".

### 🚀 Full Auto (Autonomous Execution)
If activated in Settings:
1. The stream processor detects the `<execute>` block the moment it closes.
2. It immediately dispatches an automated system prompt.
3. The command is piped silently to `node-pty`, and its `stdout` is fed back directly to the AI as a new chat context, allowing the agent to continuously self-correct errors in loops without user intervention.

## Provider Integrations

The system unifies multiple diverse API architectures under a single streaming handler:
- **Anthropic**: Maps to `/v1/messages` and parses `content_block_delta` SSE chunks.
- **OpenAI / OpenRouter / Groq**: Maps to standard `/v1/chat/completions` and parses `choices[0].delta.content`.
- **Google Gemini**: Uses the `/v1beta/models/{model}:streamGenerateContent?alt=sse` endpoint structure and parses nested `candidates` structures.
- **Ollama**: Connects over standard HTTP localhost (11434), parsing Ndjson (newline delimited JSON) rather than standard `data:` SSE blocks.