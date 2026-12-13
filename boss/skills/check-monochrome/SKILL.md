---
name: check-monochrome
description: Audit monochrome interface changes for palette compliance, keyboard focus, reduced motion and efficient streaming updates.
---

# Check monochrome

Use during VERIFY only when the approved change affects rendering. Read the active boundary. Work only with authorized files and checks. Report missing evidence as blocked.

1. Compare rendered backgrounds, text, icons, focus, selection, disabled, error and syntax states against the five approved colors. Inspect resolved values, including SVG and pseudo-elements. Ignore font antialiasing and user-forced system colors.
2. Tab through the affected views. Verify visible focus, keyboard operation and status labels without relying on color. Exercise narrow and wide layouts.
3. Inspect transition properties and keyframes. Permit only transform and opacity, 180–240ms with the approved curve. Repeat with reduced motion and keyboard input. Expect immediate updates.
4. Replay an approved stream fixture. Compare received and displayed record IDs, verify the trailing flush, and count commits per animation frame and inactive-panel renders. Distinguish measured timing from a configured target.
5. Return one compact finding per criterion with status, evidence pointer and any reproducible gap. Make no edits.
