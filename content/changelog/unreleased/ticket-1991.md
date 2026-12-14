---
date: 2026-12-14
title: Unify active v2 Treasury cash, aid, and sovereign debt settlement onto resetNationalTreasuries (#1991)
summary: >-
  Consolidated national treasury cash, international organization aid, and
  sovereign bond coupon and maturity settlement onto the single
  resetNationalTreasuries ledger for v2 Cabinet countries, and added a startup
  migration to fold any remaining legacy treasuryCashLocal balances without
  double-counting.
tags: [economy, bonds, treasury, migrations]
badges: [patch]
areas: [backend, engine]
---

## What changed

- Routed organization aid, membership bills, sovereign bond coupon/maturity funding, primary issuance, banking claims, corporate tax priority, and live Treasury cash readers onto `resetNationalTreasuries.cash` whenever a country uses v2 Cabinet reset treasuries.
- Updated reset cash settlement (`settleCashTurn`) and post-settlement fiscal crisis checks so reconciled positive cash clears resolved `debt_ceiling` fiscal crisis states.
- Added idempotent migration `2026-12-14-unify-reset-treasury-cash` (registered as a required startup migration) to fold any remaining `federalBudget.treasuryCashLocal` balance into `resetNationalTreasuries.cash` and zero the legacy field.
