---
date: 2026-12-14
title: Sovereign bond coupons and forced liquidations keep bank prop books in sync
summary: >-
  Funded sovereign bond coupons and maturities held in a bank's proprietary book
  now pay into bank reserves and report under Bond coupons, and forced
  de-leveraging returns liquidated bond units to the public float.
tags: [banking, bonds]
badges: [patch]
areas: [backend]
---

## What changed

- Funded sovereign bond coupons (`treasuryCashLedgerEnabled`) and funded sovereign maturities now honor `holder.bankPropBook` on corporate holder rows, routing cash into `bankCharter.cashReserves`, incrementing `bankCharter.sovereignCouponIncomePaidLifetime` on coupons so "Last turn earnings" reflects sovereign prop-book coupons, and recording `bank_vault` payee witnesses.
- `forceLiquidateToLeverageCap` in `src/lib/banking/propTrading.ts` now releases shrunk or closed bond units back to `publicFloat` and updates or removes the bank's `holders` row via `releasePropBondUnits`, rolling back all released bonds if a concurrency guard fails.
- Hardened `propBondHolders.ts` and `propTrading.ts` to normalize `corporationId` as `ObjectId`, reject releases on matured bonds, mark matured bonds as zero, and resolve foreign sovereign bond currencies from `bond.currencyCode` and `bond.countryId`.
