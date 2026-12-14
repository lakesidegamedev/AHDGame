---
date: 2026-12-14
title: Fix automatic pricing cost-floor traps and late-game build pacing cliffs
summary: >-
  Priced automatic seller cost floors off actual external clearing input costs
  instead of inflated bid ceilings or $0 internal transfers, released cost
  floors after severe sell-through collapses (<25%), and removed the 25
  facilities/turn linear site build cap while preserving logarithmic pacing.
tags: [corporations, economy]
badges: [patch]
areas: [backend]
---

## What changed

- **Accurate automatic cost floors:** Automatic sellers now price `variableUnitCost` from input clearing prices (`expectedInputUnitPrice`) rather than `maximumUnitPrice` bid ceilings, and pass a separate external-cash `costFloorUnitCost` (and `marketVariableUnitCost`) that discounts on-hand input stock, contract/group-supply reservations, and eligible Phase-0 `ownSitesFirst` internal transfers. Vertically integrated plants are no longer forced to post asks above clearing for `$0` internal inputs, while below-market posture floors and quote profit search keep full clearing opportunity costs.
- **Release cost floors on severe unsold gluts:** Automatic `costFloor` and `costPassthroughAskFloor` now release when realized sell-through fell below `25%` (`COST_FLOOR_RELEASE_SELL_THROUGH`), reading prior offered/sold totals from `recentOfferedByOutput` or `askBracketByOutput` so a 1–5% residual sale no longer traps a plant above clearing indefinitely.
- **Remove the late-game linear build cap:** Removed the flat `25 facilities/turn` ceiling in `capexPacing.ts` while keeping `CAPEX_PACING_LOG_SLOPE = 0.25` unchanged so early/mid-game build durations stay identical and mega-orders remain logarithmic (~3.5–5 real-life days instead of 200–1,200+ turns). Bounded `minAcceleratedRemainingTurns` by `min(ceil(p / 37.5), ceil(1 + 2 * ln(p)))` so mid-size shortages keep exact prior speedup with zero inversion while mega-orders can still accelerate.

## Developer notes

- Kept `producerQuotes.ts` and `laneQuoteBook.ts` in lockstep (`lowSellThroughLastTurn`, `costFloorUnitCost`), preserving exact TypeScript/Rust `quote_lane_books` parity without ABI changes.
- Re-verified `productionTurn.golden.json`, `nppDecisions.golden.json`, and `strategyCadence.golden.json`.
