---
date: 2026-12-09
title: Align Central Bank header metric baselines and add GDP growth tooltip
summary: >-
  Fixes vertical misalignment on the GDP growth figure in the Central Bank
  header bar by standardizing figure label height and adding an info tooltip.
tags: [central-bank, ui]
badges: [patch]
areas: [frontend]
---

## What changed

- Standardized `CentralBankFigure` label row height (`min-h-6`) to match `InfoTooltip` triggers (`24px`), keeping all metric values on a single baseline regardless of whether a label has a tooltip.
- Added an info tooltip to the **GDP growth** header figure showing annualized nominal GDP growth and implied real GDP growth after CPI.
