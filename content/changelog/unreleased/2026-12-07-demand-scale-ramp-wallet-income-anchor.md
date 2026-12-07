---
date: 2026-12-07
title: Count all household inflows in M4 demand-scale ramp wallet brake
summary: >-
  The M4 demand-scale ramp now counts non-wage corporate operating income, AI
  corporate dividend sweeps, federal and state household transfers, and
  public-float capital income alongside wages when measuring household wallet
  cash turns, preventing high-production countries from deadlocking on false
  wallet-overhang brakes. Active broad disinflation with healthy market fill
  rates also smoothly widens the wallet-overhang threshold toward 3.5/4.0 turns.
tags: [economy]
badges: [patch]
areas: [backend]
---

## What changed

- `src/lib/turn/corporation/demandScaleRampTurn.ts` & `src/lib/turn/corporation/producerTurnDemand.ts`:
  - Included all actual per-turn household wallet inflows already in memory when computing `householdTurnIncomeAnchor`: corporate wages (`labourCost`), non-wage corporate operating income (`otherOperatingCost`), prior-turn AI corporate dividend distributions (`(1 - RETAINED_PROFIT_SHARE) * max(0, corpNetProfit)` routed by `firstWalletByCorp`, ignoring mothballed, stale-turn, player, and state-owned corporations), federal household transfers (`householdTransferAnnual` at `operatingScale`, including expanded keys when consumer/state budgets are active), enacted state welfare transfers, and public-float equity/bond income (`consumerOverlay.floatPoolAnchorByWallet`).
- `src/lib/market/producerMarket/rules/demandScaleRamp.ts`:
  - Smoothly widened the `wallet_overhang` onset/tripwire from `2.7 / 3.1` turns toward `3.5 / 4.0` turns (`walletKnee` / `walletSpan`, with `allGatesGreen` aligned at `walletTurns <= walletKnee`) during active broad disinflation (`medianPriceDrift < 0`) with healthy market clearing (`fillRate > 0.80`), while preserving the strict `2.7 / 3.1` brake on flat, rising, or supply-short markets.
- `src/lib/market/producerMarket/publicBuyerRules.ts`:
  - Exported `householdTransferAnnual` so turn ramp income accounting shares the exact federal transfer category definition.
- `src/lib/market/producerMarket/rules/demandScaleRamp.test.ts` & `src/lib/turn/corporation/demandScaleRamp.test.ts`:
  - Added unit, orchestrator, and end-to-end `runFundedProducerTurn` regression coverage for full household income accounting (including multinational AI dividend routing and exclusions) and smooth disinflation wallet-brake relaxation.
