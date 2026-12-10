---
date: 2026-12-10
title: Restore commodity badge and flow bar colors on sector Market & supply
summary: >-
  Restores per-commodity icon colors and muted semantic flow bar colors in the
  sector detail Inputs & Outputs and Resource Capacity panels while keeping body
  copy and totals calm.
tags: [corporations, ui]
badges: [patch]
areas: [frontend]
---

## What changed

- Restored each commodity's signature color badge (`COMMODITY_COLORS`) on input and output cards in `InputsOutputsPanel`.
- Restored distinct blue (own sites) and green (market cash) fills on the segmented supply/sales bars, legend dots, and healthy deposit bars in `ResourceCapacityPanel`, while keeping surrounding copy, prices, and totals calm.
