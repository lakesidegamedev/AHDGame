---
date: 2026-12-28
title: Sovereign bond coupons prioritize real holders and allow partial arrears paydowns
summary: >-
  Funded sovereign coupon settlement now pays player, corporate, and imperial
  bondholders ahead of synthetic market pools regardless of fiscal scale stage,
  and applies available treasury cash as pro-rata partial paydowns on oversized
  unpaid player coupon claims.
tags: [bonds, economy, banking]
badges: [minor]
areas: [backend]
---

When a sovereign treasury is short of spendable cash, unpaid bond coupons owed to real characters and corporations now settle ahead of synthetic bond pool, index fund, and NPP holdings, and synthetic market claims no longer spend treasury cash while unpaid player coupon arrears remain.

If a treasury has positive cash that is still smaller than the oldest unpaid player coupon claim, it now pays down that claim incrementally each turn on a pro-rata basis using the frozen coupon quotes. Unpaid sovereign coupon totals on corporate financials and bank views automatically reflect the remaining balance after each partial payment.
