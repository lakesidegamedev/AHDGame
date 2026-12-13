---
date: 2026-12-13
title: Bank investment income reaches the earnings line
summary: Coupons on a bank's own bond holdings now credit its reserves and are reported in the bank's last-turn earnings instead of landing silently in company cash.
---

## Player notes

- Interest on bonds held in a bank's investment portfolio now goes into the bank's own reserves and shows up in the bank's "Last turn earnings" panel, under **Bond coupons**.
- If the bank's charter is no longer active, the interest is paid into the company's cash instead of being lost.

## Developer notes

- `bankPropBookCouponCashOps` (`src/lib/turn/bondTurnCoupons.ts`) plans the cash leg for `bankPropBook` holder coupons previously written inline in `bondTurn`, and now increments `bankCharter.sovereignCouponIncomePaidLifetime` alongside `cashReserves`. The banking pass books the difference into `lastBankingIncome` / `lastBankingSovereignCouponIncome` through `unbookedSovereignAssetIncome`, so the coupon is reported as income rather than only raising cash.
- A prop-book holding whose charter is not `active` has no reserve account: its coupon is returned as `uncredited` and settled through `liquidCapital`, where it was paid before.
- The console row is relabelled "Bond coupons" because the counter now covers prop-book corporate bonds as well as sovereign bills.
