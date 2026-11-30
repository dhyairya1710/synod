---
name: synod-ui
description: Unified design, psychological UX, motion restraint, and accessibility skill for the SYNOD Electron + React desktop workspace. Read and follow before building or modifying any component in src/.
---

# SYNOD UI — Precision Desktop Orchestrator Skill

Synthesizes non-conflicting rules from **Impeccable** (Operate mode & craft floor), **Hallmark** (anti-slop floor), **Vercel Web Design Guidelines** (accessibility, focus, forms, typography, overflow), **Motion Anything** (restraint budget & GPU compositing), **Genjutsu** (interaction thesis & interruptibility), **UI/UX Pro Max** (hierarchy & token discipline), **Anthropic Frontend Design** (intentional typography & active-voice copy), and **MengTo/Skills** (layered depth & crisp CSS restraint).

Use **Operate** mode: users come here to inspect DAG runs, trigger steps, review diffs/logs, approve or fix work, and monitor live streaming output. Precision, scanability, and zero latency outrank ornamentation.

---

## 1. Aesthetic & Palette Lock

- **Style:** Dark, minimalist, precision-instrument desktop UI (Linear / Raycast / Zed discipline).
- **Surfaces & Depth:** Deep neutral dark luminance steps (`#0a0a0c` canvas, `#111114` rail/panel, `#16161a` elevated surface, `#1c1c21` hover) separated by `1px` hairline borders (`rgba(255, 255, 255, 0.08)` / `rgba(255, 255, 255, 0.14)`), **not** heavy drop shadows or nested card-in-card soup.
- **Tokens Only:** Every color, radius, spacing step, and font family flows through CSS custom properties declared in `:root`. Never invent ad-hoc purple/blue/neon colors.
- **Accent Discipline:** Monochrome text/chrome (`#F4F4F5` primary, `#A1A1AA` secondary, `#71717A` muted) with warm gold/cream (`#F5C990` / `#FFC099`) reserved strictly for primary actions, active step indicators, and `:focus-visible` outlines.
- **Typography:** Clean sans UI face + crisp monospace (`font-variant-numeric: tabular-nums`) for run IDs, revisions, retry counts, timestamps, diffs, and logs. Never italicize one word inside a roman heading.
- **Strict Bans:**
  - NO neon glows, purple/pink/blue AI gradients, or rainbow borders.
  - NO gratuitous 3D/WebGL, confetti, or continuous background loops unrelated to active execution.
  - NO ALL-CAPS tracked eyebrow spam (`tracking-widest uppercase`) above headings, NO middle-dot meta string soup (`A · B · C`), NO decorative floating pills, NO marketing hero banners, NO arrows glued onto labels (`Run →`).

---

## 2. Psychological UX & Reachability

- **Fitts's Law & Action Zones:** Primary workflow controls (`Init`, `Run`, `Approve`, `Fix`, `Cancel`) live in fixed, low-travel header/action bars with minimum desktop hit targets `>= 32px` (`h-8` / `min-h-[32px]`).
- **Keyboard Shortcuts:** Support quick keyboard navigation and hotkeys (`Ctrl+K` / `Cmd+K` to open/focus new-run or quick switch, `Enter` to submit inline prompts/fix reasons, `Esc` to close inline forms/dialogs).
- **Optimistic Immediate Feedback (< 16ms):** Every click, focus, or toggle responds within one frame via `transform: scale(0.98)` / instant pending state while IPC executes, paired with live NDJSON `EngineEvent` streaming so the user never stares at a dead UI.
- **Plain Active-Voice Copy & Empty/Error States:**
  - Buttons say exactly what happens (`Initialize run`, `Run ready batch`, `Approve step`, `Request fix`, `Cancel stream`).
  - Never apologize or leave vague messages. Errors state what failed and the exact next corrective action.
  - Empty states guide action cleanly (`No workflow runs yet — initialize a run to start orchestrating steps.`).
- **Reflow, Truncation & Semantic Badges:**
  - Flex/grid children holding text MUST carry `min-w-0` so `truncate` / `overflow-wrap: break-word` never blows out horizontal layout (`overflow-x: clip` on root).
  - Status badges MUST pair semantic icon + explicit label (`Ready`, `Running`, `Needs approval`, `Approved`, `Failed`, `Stale`, `Blocked`) — never rely on color dots alone.

---

## 3. Motion Restraint Budget

Before implementing or modifying any animated view, write a **2-line Interaction Thesis**:
> **Interaction Thesis:** *What changes spatially when the user acts or an event streams, why that motion helps comprehension, and what stays still.*

Hard rules:
- **GPU-Composited 2D Only:** Animate only `transform`, `opacity`, and subtle `clip-path`. **NEVER** animate `width`, `height`, `top`, `left`, `margin`, `padding`, or `box-shadow`. **NEVER** write `transition: all` — list explicit properties (`transition: transform 150ms ..., opacity 150ms ...`).
- **Duration Caps:**
  - Micro-interactions (button press, row selection, focus, hover): `120–180ms` (`cubic-bezier(0.2, 0.8, 0.2, 1)`).
  - Panel/drawer/inline-form transitions: `200–260ms` (`cubic-bezier(0.2, 0.8, 0.2, 1)`).
  - Hard ceiling: **nothing > 300ms**.
- **Interruptibility & Reduced Motion:**
  - Repeated triggers or rapid run switches must cleanly cancel prior transitions and resolve immediately to the exact final semantic state and focus target.
  - Only active `Running` state may show a subtle restrained progress pulse/indicator (≤ 1 ambient loop on screen); everything else stays static until acted on.
  - Always include `@media (prefers-reduced-motion: reduce)` collapsing movement/travel to instant state or minimal opacity crossfade.

---

## 4. Mandatory Verification Gate

Before finishing any UI task, pass all checks:
1. **Accessibility & Keyboard:** All interactive controls are native `<button>`, `<a href>`, `<input>`, `<select>`, `<textarea>` (no clickable `<div>`); icon-only buttons have `aria-label`; inputs have `<label>` or `aria-label`; `:focus-visible` ring is crisp `#F5C990`; async live updates use `aria-live="polite"`; contrast passes WCAG AA (`>= 4.5:1` for text).
2. **Anti-Slop Audit:** Zero literal non-token AI gradients, zero `transition: all`, zero layout-thrashing animations, zero tracked ALL-CAPS eyebrow labels, zero `min-w-0` missing on truncating flex rows, zero dead-end empty/error states.
3. **Build & Test Gate:** `npx tsc --noEmit`, Electron TypeScript check, `npx vitest run`, and `npm run build` (`tsc -b && vite build`) all exit `0`.
