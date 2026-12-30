---
date: 2026-12-28
title: Show pre-1.24 build orders in their original plant size
summary: >-
  In-flight build orders placed before the 25x plant size consolidation now
  display their ordered, finished, and per-turn arrival counts using the plant
  size stamped on the order instead of the new sector quantum.
tags: [corporations, economy, ui]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- Passed each build order's stamped `plantUnits` through the sector detail plants payload (`PlantBuildOrderView`).
- Updated `plantBuildProgress()` to count each order using its stamped `plantUnits` when present (falling back to the sector's current plant size), while keeping `wholeBuiltPlantCount()` denominated in the sector's current size so small legacy partial deliveries do not subtract a full new plant from the header count.
- Updated `PlantPanel` to calculate per-turn arrival rates in the order's stamped plant size and show a `legacy <size>-unit` note when an in-flight order predates the sector's current plant size.
