---
date: 2026-12-13
title: Further smooth inflation pace, taper savings-flow lookback, and cap direct crisis inflation shocks
summary: >-
  Tightened V2 inflation inertia and per-turn step caps to eliminate single-turn jumps at high inflation, replaced the 12-turn hard savings-flow cliff with a linearly tapered 24-turn decay window, and bounded direct crisis inflation shocks.
tags: [economy, central-bank, inflation, crises, balance]
badges: [patch]
areas: [engine, backend]
---

## What changed

- **Smoother V2 inflation and expectations pace:** Increased V2 inertia to `0.82` (with `0.02` anchored mean reversion), tightened per-turn step caps (`+/-0.35 pp/turn` below 12% CPI, `+/-0.70 pp/turn` for 12-20%, `+0.90 pp/turn` at 20%+ without hyperinflation fuel, and smooth upward/downward ramps above 20% with no 30% cliff), moderated the deep-deflation recovery cap (`+0.70 pp/turn`), and slowed adaptive consumer expectations learning to `0.05` anchored / `0.085` off-target.
- **Tapered 24-turn savings-flow window:** Replaced the 12-turn boxcar window on `savingsLedger` deposit/withdrawal pressure with a shared linearly tapered 24-turn decay pipeline (`buildSavingsFlowPipeline`) across `inflationRecalc`, the Central Bank detail view, and admin inflation diagnostics so large flows fade smoothly instead of snapping off at turn 13.
- **Bounded direct crisis inflation shocks:** Added pure rules in `src/lib/crises/rules/inflationShock.ts` capping direct per-turn crisis `$inc` inflation deltas per country at `+/-0.50 pp/turn` (even across stacked simultaneous crises in `crisisTurn`) and one-shot crisis interaction/intent inflation shocks at `+/-0.75 pp` in `applyCrisisEffects`.
