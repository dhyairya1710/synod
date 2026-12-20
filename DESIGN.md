---
name: Synod
description: Graphite browser workspace for reviewing AI-directed work
colors:
  primary: "#F28B64"
  canvas: "#101112"
  surface: "#1C1D1F"
  divider: "#2B2D30"
  secondary: "#A6A8AC"
typography:
  display:
    fontFamily: "Geist"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  body:
    fontFamily: "Geist"
    fontSize: "1rem"
    fontWeight: 500
    lineHeight: 1.65
  code:
    fontFamily: "JetBrains Mono"
    fontSize: "0.8125rem"
rounded:
  control: "10px"
  card: "16px"
  panel: "20px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
---

# Synod interface

## Composition

The browser workspace starts with chat. Place the project name, model status and task history where the user can find them without changing modes. Keep one composer and a centered reader up to 760px wide. Preserve drafts when switching tasks. The 256px navigation rail can collapse and becomes a dialog on compact screens.

Open Plan, Activity, Changes and Usage in a right sheet around 42% of the workspace. Use a full-width reading surface on narrow screens. Expand a diff without repeating the file name in multiple navigation bars. Keep Stop available whenever an agent is working.

## Color and type

Use a graphite canvas (#101112), sidebar (#151617), elevated surface (#1C1D1F) and quiet dividers (#2B2D30). Pair primary text (#F1F1EF) and secondary text (#A6A8AC) with a warm accent (#F28B64). Reserve added and removed line colors for diffs, with textual markers. A status must make sense in grayscale.

Use locally bundled Geist Sans at 16px with a 1.65 reading line height, 14px for controls and JetBrains Mono for code and measures. Keep headings short, use sentence case and wrap long paths or expose their complete text on demand. Use the interlocking ring mark consistently.

## Interaction

- Prefer a clear primary action per decision, rounded controls of 8–12px and a 20px composer. Use shadows only for floating surfaces.
- Keep the current step and the next user decision visible. Distinguish a saved-file integrity check, a real command exit status and a model opinion.
- Give progress and phase changes polite live announcements. Keep token streams and logs still.
- Use only transform or opacity for sheet entrances. Honor reduced motion immediately, restore focus on close and provide keyboard access to every control.
- Test narrow and wide layouts, long identifiers, unavailable providers, failure recovery and large diffs. Follow the [workspace skill](.agents/skills/synod-ui/SKILL.md).
