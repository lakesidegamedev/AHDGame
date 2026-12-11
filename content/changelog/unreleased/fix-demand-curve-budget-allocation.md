---
date: 2026-12-10
title: Budget-capped buyers now fill cheaper sellers first
summary: Large budget-constrained buyers such as construction CapEx now concentrate their spending on discounted and preferred sellers instead of splitting demand evenly across every price level when requested units exceed total supply.
tags: [corporations, economy, market]
badges: [patch]
areas: [backend]
---

## Developer notes

- Enforce both `wanted` and `budget` simultaneously inside the piecewise water-fill in `allocatePreferenceGroups` (`demandCurveRules.ts`) and its Rust mirrors (`demand_curve.rs` and `settle_bin.rs`).
- Refresh both committed Rust solver artifacts (`producer_market_wasm_bg.wasm` and `producer_market_napi.linux-x64-gnu.node`) in lockstep.
