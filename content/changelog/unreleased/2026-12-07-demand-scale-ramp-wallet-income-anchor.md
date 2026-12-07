---
date: 2026-12-07
title: Count all household inflows in M4 demand-scale ramp wallet brake
summary: >-
  The M4 demand-scale ramp now counts settled non-wage corporate operating
  income, cash-capped AI corporate dividend sweeps, federal and state household
  transfers, and public-float capital income alongside wages when measuring
  household wallet cash turns, preventing high-production countries from
  deadlocking on false wallet-overhang brakes.
tags: [economy]
badges: [patch]
areas: [backend]
---

## What changed

- `src/lib/turn/corporation/demandScaleRampTurn.ts` & `src/lib/turn/corporation/producerTurnDemand.ts`:
  - Included all actual per-turn household wallet inflows already in memory when computing `householdTurnIncomeAnchor`: corporate wages (`wageBillByWallet`), settled prior-turn non-wage operating income (`producerSettlement.otherOperatingPaid`, after funding-fraction scaling and `billRun` refunds), cash-capped prior-turn AI corporate dividend sweeps computed directly through `distributeProfits` using the close’s own `ownerKindByCompany`, `cashByCorp`, and `firstWalletByCorp` maps, federal household transfers (`householdTransferAnnual` at `operatingScale` using the exact `stateBudgetsOn` flag passed to `householdTransferFunding`), enacted state welfare transfers, and public-float equity/bond income (`consumerOverlay.floatPoolAnchorByWallet`).
  - Kept the existing `2.7 / 3.1` `wallet_overhang` thresholds unchanged so this change remains a pure accounting fix.
- `src/lib/market/producerMarket/publicBuyerRules.ts`:
  - Exported `householdTransferAnnual` so turn ramp income accounting shares the canonical federal transfer category definition.
- `src/lib/turn/corporation/demandScaleRamp.test.ts`:
  - Added orchestrator and end-to-end `runFundedProducerTurn` regression coverage for settled operating income, `ownerKindByCompany` + `distributeProfits` cash-capped AI dividends (including multinational routing and non-AI/stale/mothballed exclusions), `stateBudgetsOn` federal transfer parity, and pre-transfer opening cash evaluation.
