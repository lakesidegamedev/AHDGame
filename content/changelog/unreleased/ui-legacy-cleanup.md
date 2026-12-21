---
date: 2026-12-21
title: Clean up legacy UI copy, tokens, and confirm dialogs across six pages
summary: >-
  Replaced raw internal labels, hardcoded color palettes, unformatted numbers,
  and browser confirm popups with theme tokens, shared formatters, and in-page
  dialogs across six older player views.
tags: [ui]
badges: [patch]
areas: [frontend]
---

## What changed

- Navair and conflict naval/air panels now use themed cards, styled select controls, collapsible supply details, and standard percentage and unit formatting.
- One-party regime health now displays plain-English timer and standing labels, semantic status tones, and rounded change values instead of internal dwell and band codes.
- Coalition management pages now use themed alert and action buttons with in-page confirmation dialogs instead of browser `confirm()` prompts.
- National and regional approval views replace internal `pp` margin jargon and hardcoded color pills with semantic tokens, plain labels, and turn-range labels on the history bar chart.
- Corporation sector margins, wages, and inputs/outputs panels use shared number formatters and semantic palette tokens in place of raw decimal strings and arbitrary colors.
- Party NPP management and Slate tabs now show full metric headers (`Favorability`, `Influence`, `Loyalty`, `Ambition`, `Stubbornness`), theme-consistent cards, whole-number ratings, and an in-page withdraw dialog.
