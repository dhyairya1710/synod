---
name: synod-ui
description: Interaction, typography, color and accessibility standards for the SYNOD workspace. Read before editing apps/ or packages/ui/.
---

# Synod browser and desktop UI

## Browser workspace

- Read PRODUCT.md and DESIGN.md. Use one chat-first workspace. Keep project access, new tasks, chat history, settings and stop controls reachable. Keep the sidebar at 256px. Below 960px use a light-dismiss navigation dialog.
- Use the centered reader up to 760px wide and one composer per active task. Retain drafts through async updates and navigation. Distinguish a project grant from a chat label.
- Show scope, check commands and the selected autonomy mode before execution. Preserve the host's approval and revision gates. Separate single-file checks from actual project test evidence. Never claim publication or rollback before the host confirms it.
- Open Plan, Activity, Changes and Usage in a right sheet around 42% of the viewport. Allow a full-width diff. Cover the reader on narrow screens. Track diff position per revision and mount at most 150 lines per page. Keep Stop accessible.
- Use #101112 canvas, #151617 navigation, #1C1D1F surfaces, #2B2D30 dividers, #F1F1EF primary text, #A6A8AC secondary text and #F28B64 accent. Pair statuses with words. Use 8–12px control corners and a 20px composer. Coalesce streams to one render per animation frame.

## Legacy Electron and demo

Mark window chrome draggable and controls no-drag. Keep the existing terminal session when hidden. Keep workspace shortcuts out of the terminal. Preserve the Boss interview and distinct boundary approval. Mount Graph on demand and preserve selection and zoom. Never simulate shell access in a live browser session. Keep demo activity clearly labeled.

## Typography

Use local @fontsource-variable packages through packages/ui/styles/fonts.ts. Keep the renderer offline and compatible with the existing CSP. Use Geist Sans for --font-sans and JetBrains Mono for --font-mono with tabular numerals. Keep headings concise, controls in sentence case and prose readable at narrow widths.

## Motion and accessibility

The sidebar and sheet enter from their respective edges so users can track what opened.
Reading, keyboard actions, live data and tab changes remain still.

- Use only transform or opacity for animation. Use 180â€“240ms cubic-bezier(0.22,1,0.36,1) for drawers. Resolve keyboard interactions and reduced motion immediately. Restrict hover to fine pointers. No continuous decorative loops.
- Prefer native controls, labeled dialogs with closedby="any", focus restoration and inset #FFFFFF focus-visible rings. Keep targets at least 32px and text contrast at least 4.5:1. Use a polite status for phase changes without announcing every chunk.
- Verify Enter, Shift+Enter, Escape and the shortcuts advertised on each surface. Exercise narrow and wide windows from 360 to 1920px, long IDs, oversized diffs, empty histories, missing tools, running and failed tasks.
- Inspect chat, plan, activity, diff, recovery and narrow-screen captures. Run npm run typecheck, npm test, npm run lint and npm run build. Use the embedded browser workflow for real project testing.
