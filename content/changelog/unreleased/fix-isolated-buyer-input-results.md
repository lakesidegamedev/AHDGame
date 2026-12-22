---
date: 2026-12-22
title: Guard isolated buyer lookups and pro-rata bill rounding in producer settlement
summary: Fixes TypeError on undefined order requestedUnits when an isolated account owns plants with inputs, keeps multi-plant deferred bill transfers within Kahan cash bounds, and includes cause frames in turn failure logs.
tags: [turns, economy, bugfix]
badges: [patch]
areas: [engine]
---

## What changed

- Skipped missing order results when compiling plant operating results after an account is isolated into `excludedBuyerAccounts` (`src/lib/market/producerMarket/productionResults.ts`).
- Capped sales-advance deferred bill payouts against the Kahan cash balance (`ProducerCashChanges.changeFor`) so multi-plant floating-point rounding cannot push closing cash negative (`src/lib/market/producerMarket/productionResults.ts`, `src/lib/market/producerMarket/cashChangesRules.ts`).
- Preserved nested `Error.cause` stack frames in `describeTurnError` (`src/lib/turn/faultInjection.ts`).
