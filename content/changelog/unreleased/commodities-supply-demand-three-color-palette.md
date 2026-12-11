---
date: 2026-12-11
title: Simplify Commodities supply/demand colors to green, red, and grey
summary: >-
  The Market Commodities table now uses a clean three-color palette for supply/demand bars and balance badges: red for shortages, green for gluts and surpluses, and grey for balanced markets.
tags: [markets, ui]
badges: [patch]
areas: [frontend]
---

## What changed

- Simplify the Supply / demand bar and Balance badge palette on `/market?tab=commodities` to three colors: red for shortages, green for surpluses and carried-stock gluts, and grey for balanced markets.
- Remove purple and amber accents from supply/demand bars while preserving the full new-output, old-stock, and background-economy breakdown in the hover/tap tooltip.
