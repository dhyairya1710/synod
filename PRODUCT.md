# Product
<!-- impeccable:product-schema 1 -->

## Platform
Windows-first Electron desktop workspace with a separate, offline browser preview. The preview can be opened from the project index.

## Stack
React, TypeScript, Vite and Electron. The desktop host owns workspace access and task checkpoints. Existing engine runs use Rust and SQLite.

## Users
People directing AI-assisted project work, from first-time users copying a goal to developers reviewing changes and diagnosing failed runs.

## Product Purpose
Help a user take an idea through clarification, planning, file review and verification. Users should be able to predict each disk write and understand what evidence supports the result.

## Positioning
A local-first workspace for directing AI work with explicit control over scope and model handoffs.

## Operating Context
Tasks can span app restarts. Some users work in narrow windows, navigate by keyboard, or have no model server. Setup must be optional, resumable and safe to explore.

## Capabilities and Constraints
- Desktop supports manual handoffs and named models through a configured endpoint. The preview simulates work in memory.
- Defaults apply to future tasks. Existing interviews and approved tasks retain their decisions.
- The setup exercise must never access project files or send prompts. Choosing a default directory saves only a preference.
- Confirming a live brief writes AGENTS.md. Separate approval starts planning. Users review proposed content before applying it.

## Brand Commitments
Keep the Synod name, interlocking ring mark, monochrome identity and quiet focus on the task.

## Evidence on Hand
The product brief, Boss workflow contract, Electron adapters, renderer, README and verification tests define current behavior.

## Product Principles
Make the first useful action obvious. Separate practice from real work. Protect edits during recovery. Keep common keyboard paths immediate and expose advanced controls on demand.

## Accessibility & Inclusion
Provide keyboard access, visible focus, persistent labels, reduced motion and textual status alongside symbols. Support 360px-wide windows, large text, long project paths and missing preference storage.
