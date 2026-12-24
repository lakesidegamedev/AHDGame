---
date: 2026-12-24
title: Bond coupon tax follows the coupons actually paid
summary: Corporate tax on bond coupon income is now charged on the coupons a corporation received, not on coupons that are still unpaid in sovereign arrears.
tags: [bonds, corporations, taxation]
badges: [patch]
areas: [backend]
---

## What changed

- With the treasury cash ledger active, the corporate tax base for bond coupon income is the previous turn's settled coupon income, which only includes coupons actually paid.
- Sovereign coupons a government has not paid stay in unpaid claims and are no longer taxed as income before they arrive.
- Coupons credited to a chartered bank's reserve book now count in settled coupon income on the turn history row.
