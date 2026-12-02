---
date: 2026-12-02
title: Momentum-based demand scale ramp brakes, glide tuning, and live wallet overhang
summary: >-
  Switched the opt-in M4 demand-scale ramp's price and shortage circuit breakers
  to rolling momentum baselines so pre-existing legacy shortages do not lock out
  demand recovery, added operator glide tuning knobs, and wired live household
  wallet balances for wallet overhang detection.
tags: [economy, market]
badges: [patch]
areas: [engine]
---

## What changed

- Replaced raw absolute price-level braking in the M4 demand-scale ramp with rolling EMA momentum baselines (`medianPriceEma`, `p90PriceEma`, `maxPriceEma`, `shortageShareEma`) so flat or cooling legacy shortage prices do not freeze demand below capacity while active price acceleration still trips the circuit breakers and pauses plateau unlocks.
- Prevented deflationary oversupply unprofitability from cutting demand downward (`solvencyHeat` only applies when prices are rising) and switched `extractionCeilingFactor` from a single-sector minimum to the mean across active extraction sectors.
- Added opt-in `gameConfig` tuning knobs (`producerDemandScaleRampMaxRise`, `producerDemandScaleRampMaxLead`, `producerDemandScaleRampGlideShare`) defaulting to the previous values for full backward compatibility while allowing operators to configure a faster guarded glide to the `1%` plateau.
- Loaded live household wallet balances from `producerEconomyAccounts` (backing out already-applied same-turn conserved transfers on crash retry) so `wallet_overhang` monitors real wallet cash accumulation in live worlds.
