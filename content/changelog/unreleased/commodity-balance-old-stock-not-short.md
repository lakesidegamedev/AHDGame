---
date: 2026-12-07
title: World commodities table shows carried old stock in supply totals
summary: >-
  Listed carried old stock alongside total supply in the world commodities
  table and added draw-down details to balance tooltips.
tags: [economy]
badges: [patch]
areas: [frontend]
---

## What changed

- The **Supply / demand per turn** column in the world commodities table now shows carried stock (`incl. X old stock`) when unsold stock from earlier turns is included in total supply.
- Balance tooltips now include new output alongside carried stock when old stock is drawing down to cover orders, including balanced markets where carried stock bridges the gap.
