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

- Replaced raw absolute price-level braking in the M4 demand-scale ramp with rolling EMA momentum baselines (`medianPriceEma`, `p90PriceEma`, `maxPriceEma`, `shortageShareEma`) so flat or cooling legacy shortage prices do not freeze demand below capacity while active price acceleration and shortage surges still trip the circuit breakers and pause plateau unlocks.
- Prevented deflationary oversupply unprofitability from cutting demand downward (`solvencyHeat` only applies when prices are rising) and switched `extractionCeilingFactor` from a single-sector minimum to the mean across active extraction sectors.
- Added opt-in `gameConfig` tuning knobs (`producerDemandScaleRampMaxRise`, `producerDemandScaleRampMaxLead`, `producerDemandScaleRampGlideShare`) defaulting to the previous values for full backward compatibility; `glideShare` supersedes `maxLead` only while `brakeHeat === 0` and snaps immediately back to `capacityTarget` on any brake heat or pause.
- Loaded live budget-country household wallet balances from `producerEconomyAccounts` (skipping wallets without observed exchange rates and persisting a per-turn pre-move opening snapshot before any same-turn household wallet transfer runs) so `wallet_overhang` monitors exact opening wallet cash even across crash retries.
