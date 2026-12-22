---
date: 2026-12-22
title: Refresh high-traffic and legacy UI views with theme tokens and clean formatting
summary: >-
  Fixed theme-breaking contrast bugs, missing glyphs, unclipped action and pledge controls,
  raw number formatting, and browser confirm dialogs across core high-traffic pages
  (Portfolio, Market, Congress Bills and Leadership, Presidential Primary, Parties,
  Sector Operations, and the global StatusBar) as well as Coalition, Approval, Navair, and Regime pages.
tags: [ui]
badges: [minor]
areas: [frontend]
---

## What changed

- Portfolio and Sovereign Bond Holdings now render on theme-consistent cards instead of white boxes in dark mode, with single-line KPI metrics and grouped chart toggles.
- Stock Market corporation listings and Sector Hero cards render dark-theme factory icon fallbacks instead of blank white squares, with non-wrapping column headers and clear fallback guards.
- Congress Bills replace missing countdown glyphs with clock icons and remove sidebar height clipping so Public Vote Pledges remain accessible; Congress Leadership sections use semantic action buttons and in-page confirmations.
- Presidential Primary standings and Elections tables replace tofu pin icons with map icons, spell out standings column headers, and move admin actions and home-state surges to themed confirm dialogs.
- Party Hub, Caucuses, Treasury, and the global StatusBar standardize numbers via shared formatters and replace hardcoded palette colors with semantic theme tokens.
- Coalition and Government Approval feature restructured two-column layouts, vote ratio bars, two-column condition driver cards, and a scaled 10-turn approval history bar chart.
- Sector Margins, Commodity Flows, Union Busting, Navair, Regime Health, and Party NPP/Slate views use collision-free layout spacing, theme tokens, and accessible labels.
