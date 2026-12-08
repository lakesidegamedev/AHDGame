---
date: 2026-12-08
title: Removed discontinuous >100% sector-formation cliff in regional GDP growth
summary: Regional corporate output growth above +100% YoY now saturates smoothly at the +15% sector-signal cap instead of collapsing to +0.5% and throwing rapidly expanding industrial states into recession.
tags: [economy]
badges: [patch]
areas: [backend]
---

## What changed

- Removed the legacy `> 100% → +0.5%` `SECTOR_FORMATION_GROWTH_PCT` step cutoff from `realRevenueGrowth` (`src/lib/metricEngine/rules/revenueGrowthSignal.ts`).
- Rapid real physical output expansions above `+100%` YoY (such as major industrial capex waves in mature regions) now stay strictly monotone and saturate at `SECTOR_SIGNAL_MAX` (`+15%`), while tiny founding-window corporate bases remain naturally damped by `shareWeightedGrowth` (`owned / (owned + background)`).
