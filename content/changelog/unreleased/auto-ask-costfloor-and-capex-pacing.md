---
date: 2026-12-14
title: Fix automatic pricing cost-floor traps and late-game build pacing cliffs
summary: >-
  Priced automatic seller cost floors off actual external clearing input costs
  instead of inflated bid ceilings or $0 internal transfers, released cost
  floors after severe sell-through collapses (<25%), and replaced the 25
  facilities/turn linear site build cap with smooth logarithmic pacing.
tags: [corporations, economy]
badges: [patch]
areas: [backend]
---

## What changed

- **Accurate automatic cost floors:** Automatic sellers now calculate `variableUnitCost` for `costFloor` and `costPassthroughAskFloor` from input clearing prices (`expectedInputUnitPrice`) rather than `maximumUnitPrice` bid ceilings, and discount on-hand input stock, contract/group-supply reservations (at their reservation price), and eligible `ownSitesFirst` internal transfers so vertically integrated plants are not forced to post asks above market clearing for `$0` internal inputs.
- **Release cost floors on severe unsold gluts:** Automatic `costFloor` and `costPassthroughAskFloor` now release when realized sell-through fell below `25%` (`COST_FLOOR_RELEASE_SELL_THROUGH`), reading prior offered/sold totals from `recentOfferedByOutput` or `askBracketByOutput` so a 1–5% residual sale no longer traps a plant above clearing indefinitely.
- **Smooth sublinear build pacing:** Replaced the linear `25 facilities/turn` (and `37.5/turn` emergency speedup) site caps in `capexPacing.ts` with smooth logarithmic pacing (`CAPEX_PACING_LOG_SLOPE = 0.12`) and a sublinear emergency acceleration floor so large late-game orders scale cleanly (~2–4 real-life days) instead of stretching to 200–1,200+ turns and collapsing capital-goods demand.

## Developer notes

- Kept `producerQuotes.ts` and `laneQuoteBook.ts` in lockstep (`lowSellThroughLastTurn`), preserving exact TypeScript/Rust `quote_lane_books` parity without ABI changes.
- Updated `productionTurn.golden.json` and `nppDecisions.golden.json` for the intended automatic-pricing and build-duration changes.
