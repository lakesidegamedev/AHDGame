---
date: 2026-12-06
title: Small defence contracts shrink to a few lots
summary: >-
  The defence board's small band is now one to three lots, so a posting lands in the hundreds of
  thousands to low millions instead of tens of millions, and half the board is small work. Small
  orders pick the newest cheap platform in each arm, and the contract panel's arm tabs and
  statistics table were given their own rows and more room so they read cleanly.
tags: [military, balance, frontend]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- `src/lib/military/procurementBoard/rules.ts`: small postings are now one to three lots, capped at three, and every other posting is a small one.
- `src/lib/military/procurementBoard/programmes.ts`: added modern small equipment for every arm, and the small band picks the cheapest, newest, best-grade platform.
- `src/components/corporation/DefenceContractsTab.tsx`: arm tabs sit in their own row above the board and the order book, the summary uses five columns, and the board table merges the deadline with the turns left and folds the per-lot price into the value cell, so it no longer clips at laptop widths. The arm statistics table keeps a minimum width and scrolls on phones.
- `src/lib/military/procurementBoard/rules.test.ts` and `src/components/corporation/DefenceContractsTab.test.tsx`: cover the smaller band, the modern small platforms in every arm, the merged deadline cell and the responsive headings.

## Why

At roughly 15 lots a small posting was worth tens of millions, which a small company still could not fund. A few lots puts it in the hundreds of thousands to low millions, and half the board being small work gives small suppliers a steady pipeline. The arm tabs and statistics are only useful if they fit on the page, so they moved out of the section heading rows and the board table lost two columns.
