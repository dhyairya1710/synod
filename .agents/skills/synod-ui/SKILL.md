---
name: synod-ui
description: Interaction, typography, color and accessibility standards for the SYNOD desktop workspace. Read before editing src/.
---

# SYNOD desktop UI

## Workspace

- Keep the sidebar at 256px. Collapse it into a top-left toggle. Below 960px use a light-dismiss dialog for task navigation. Keep New task, search, recent goals, Terminal and Settings reachable. Mark window chrome draggable and all controls, sheets and dialogs no-drag.
- Flow and Simple are the defaults. Show the prompt, human-readable phases, live answers, file counts and approval in a centered reading column up to 760px. Keep feedback and step selection in a single bottom composer. Retain drafts per task and step during async updates.
- New tasks enter the Boss interview, confirm the brief and wait for separate boundary approval before Plan. Existing engine runs retain their own step controls. Approve & continue approves exactly the selected step and runs eligible work. Honor dependency and review gates. Undo changes reviews an available snapshot command. Never claim a rollback before the engine confirms it.
- Mount Graph on demand. Preserve selection and zoom when switching views. Show readable status text and keep badges visible for long identifiers.
- Simple uses Plan, Build, Verify, Done, Ready for your review and Needs attention. Dev exposes agent picks, concurrency, shell checks, revisions, retries, raw events and Rollback. Keep technical metadata out of Simple.
- Open Output, Changes or Stream in a right sheet around 42% of the viewport. Cover the reader on narrow screens. Remember scroll and diff page per step and revision. Mount at most 150 diff lines per page. Keep Stop accessible during streaming.
- Preserve the existing terminal session when hidden. Ctrl/Cmd + backtick toggles the drawer from home, Flow and Graph. Keep workspace shortcuts out of the terminal. Never simulate shell access in the browser preview.

## Monochrome

Use #000000 for canvas, #111111 for surfaces, #262626 for dividers, #FFFFFF for primary text, actions and focus rings, and #A3A3A3 for muted text. Pair statuses with text. Use 16–20px corners for elevated surfaces and 22px for the composer. Follow boss/templates/AGENTS.md for the interaction contract. Coalesce streams to one render per animation frame.

## Typography

Use local @fontsource-variable packages through src/fonts.ts. Keep the renderer offline and compatible with the existing CSP. Use Bricolage Grotesque for --font-display with -0.03em tracking, Plus Jakarta Sans for --font-sans, and JetBrains Mono for --font-mono with tabular numerals. Keep headings concise, controls in sentence case and prose readable at narrow widths.

## Motion and accessibility

The sidebar and sheet enter from their respective edges so users can track what opened.
Reading, keyboard actions, live data and tab changes remain still.

- Use only transform or opacity for animation. Use 180–240ms cubic-bezier(0.22,1,0.36,1) for drawers. Resolve keyboard interactions and reduced motion immediately. Restrict hover to fine pointers. No continuous decorative loops.
- Prefer native controls, labeled dialogs with closedby="any", focus restoration and inset #FFFFFF focus-visible rings. Keep targets at least 32px and text contrast at least 4.5:1. Use a polite status for phase changes without announcing every chunk.
- Verify Enter, Shift+Enter, Escape, Ctrl/Cmd+N, Ctrl/Cmd+K, Ctrl/Cmd+backtick, graph arrows, step actions and keyboard resize. Exercise narrow and wide windows from 360 to 1920px, long IDs, oversized diffs, locked defaults, empty histories, running and failed tasks.
- Review captured home, Flow with Changes, Graph and narrow screens. Run npx tsc -b, npx vitest run, npm run lint and npm run build. Check the file preview and desktop renderer for errors.
