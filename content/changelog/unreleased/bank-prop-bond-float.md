---
date: 2026-12-12
title: Bank bond purchases draw from the issue
summary: Bonds bought for a bank's investment portfolio now come out of the bond's available units, and the bank is paid its coupons into its own reserves.
---

## Player notes

- Buying bonds for a bank's investment portfolio now uses up the units available on that bond, so the same units cannot be bought twice.
- Coupon payments on those holdings now reach the bank's treasury reserves.

## Developer notes

- `openPosition`/`closePosition` for `asset: "bond"` reserve and release `bonds.publicFloat` and maintain a `bankPropBook` holder row on the bond.
- `accrueBondCoupons` routes `bankPropBook` holder coupons to a separate map that `bondTurn` credits to `bankCharter.cashReserves`; ordinary corporate holders and `bankTreasuryTradeId` lots are unchanged.
