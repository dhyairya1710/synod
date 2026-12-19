# Product
<!-- impeccable:product-schema 1 -->

## Platform
Synod is a Windows-first local workspace served by a Rust executable in the user's browser. The [public developer preview](https://github.com/dhyairya1710/synod/releases/tag/v0.1.0) supports chat and one-file review. Repository tasks are in development. Keep preview and development claims distinct.

## Users
Developers who want one place to discuss a change, direct their coding tools and decide what enters a project. People without a configured model should be able to explore the interface and understand what they need.

## Product purpose
Help users take a goal through scope, plan, implementation, checks and review. Make every consequential action explicit. Keep progress, failures and next steps visible without requiring knowledge of internal services.

## Operating context
The Rust host owns project grants, the task journal, command execution and Git operations. The browser owns presentation and typed requests. Chat can work without a project. Electron remains for compatibility and the Orbit walkthrough uses simulated data only.

## Principles
- Start with the conversation. Show task state, access, the selected runner and usage where the user makes decisions.
- Clarify which paths and context an agent can receive. Make optional roles and additional requests visible.
- Separate checking saved file contents from testing a project. Show command, evidence and status. Never infer correctness from a generated claim.
- Protect local edits. A repository task works from committed HEAD and creates a local branch only after explicit approval. The older one-file route writes in place after approval.
- Preserve drafts and failed-task evidence. Never replay work silently after a disconnect.
- Keep Synod's ring mark, quiet graphite surfaces, warm accent and readable spacing. Expose technical detail on demand.

## Accessibility
Use text alongside status colors, persistent input labels, visible keyboard focus and reduced motion. Keep navigation, check output, diff review and stopping a task usable at 360px and with large text. See [design standards](DESIGN.md).
