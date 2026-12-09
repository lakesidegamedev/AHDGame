---
date: 2026-12-08
title: Skip commodity repricing when corporation actions are paused
summary: >-
  Pauses commodityPrices and extraction contractSettlement alongside corporationTurn when
  corporationActionsPaused is active, and blocks commodity pricing from silently falling back
  to legacy formulas on a funded world when no funded turn settled.
tags: [economy, commodities, turns]
badges: [patch]
areas: [backend]
---

## What changed

- Skipped `commodityPrices` and `contractSettlement` with `manualPause` whenever an admin pauses corporation actions (`corporationActionsPaused`), preventing commodity prices, demand totals, and Top consumers tables from falling back to legacy estimates when `corporationTurn` did not run.
- Hardened `processCommodityPriceTurn` to check `producerMarketLiveFromTurn` and the funded world latch whenever no turn claim exists, refusing silent legacy fallback on funded worlds so funded scarcity multipliers cannot be clipped back to the legacy 2.5x ceiling.
