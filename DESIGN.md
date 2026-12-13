---
name: Synod
description: Monochrome desktop workspace for reviewing AI-directed work
colors:
  primary: "#FFFFFF"
  canvas: "#000000"
  surface: "#111111"
  divider: "#262626"
  secondary: "#A3A3A3"
typography:
  display:
    fontFamily: "Bricolage Grotesque"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.03em"
  body:
    fontFamily: "Plus Jakarta Sans"
    fontSize: "0.875rem"
    fontWeight: 500
    lineHeight: 1.6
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

# Design System

## Overview
Use a precise desktop layout for repeated work. Reserve the unfolding ring mark and a still field of contour lines for the welcome screen. Setup guides one decision at a time. The exercise uses the production file comparison controls.

## Colors
Use the tokens in src/index.css. White identifies the primary action and keyboard focus. Charcoal separates navigation from the black working area. Muted gray carries supporting text. Pair every state with words or a distinct glyph.

## Typography
Use the three bundled variable fonts. Balance heading lines. Use tabular figures for evidence, counts and line numbers. Preserve file paths with wrapping or a full-text tooltip.

## Layout
Keep the navigation rail at 256px. At widths below 960px use the sidebar dialog. Keep the reading area within 760px, setup within 560px, the app picker within 660px and code internally scrollable. Maintain window controls and draggable titlebar space. Preserve keyboard resizing of the terminal.

## Elevation & Depth
Let a hairline or adjacent neutral surface separate tools. Use restrained directional shadows only for floating panels. No glow or moving blur.

## Shapes
Rounded controls, 16px file reviews and 20px dialogs. Reserve pills for short actions. Use Lucide SVGs for controls.

## Components
- Provide a visible focus ring and distinct hover, pressed and disabled states. Keep desktop buttons at least 32px high and primary setup controls at least 44px.
- Onboarding has a single next action, Back and Skip. Save each decision explicitly. Show the active server origin without credentials.
- Offer Changes, Original and Proposed views. Keep file changes, model evidence and host checks distinguishable.

## Do's and Don'ts
Use 180ms for presses and 320ms for panels. On navigation, fade the previous page over 260ms and bring in the next over 540ms with a 120ms offset. Reverse the direction on Back. Respect reduced motion and keep keyboard focus immediate. Do not animate reading text or live numerical updates. Preserve draft content when moving between settings and setup.


## Component references

The Boss picker adapts the native input, selectable wrapper and inner control pattern from [WhiteNervosa on Uiverse](https://uiverse.io/WhiteNervosa/wicked-deer-90). The staggered entrance uses [Magic UI Blur Fade](https://magicui.design/docs/components/blur-fade) with zero blur. The team overview uses the [Magic UI Animated Beam](https://magicui.design/docs/components/animated-beam) pattern for a single pass through the stage connections. These local adaptations use CSS and native view transitions. They require no remote scripts or styles. See [UI notices](UI-NOTICES.md).
