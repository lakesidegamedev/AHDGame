---
date: 2026-12-11
title: Reconcile CEO Office, Financials, and Overview net income and unpaid bond coupons
summary: Added missing Bank loan interest, Cost of goods resold, and Subsidy received lines to CEO Office, reconciled CEO Office and Overview against last turn's recorded net income, and surfaced when issuer arrears or new holdings cause bond coupon payouts to differ from forecast.
tags: [corporations, bonds, ui]
badges: [patch]
areas: [frontend, backend]
---

## Developer notes

- Expose `realizedBondCouponIncome` and `realizedBondCouponExpected` on the corporation detail financials payload (fogged uniformly under financial fog-of-war) and add `bondCouponSettlementStatus` to `src/lib/corporations/rules/incomeBasis.ts`.
- Align `CeoBudgetPanel.tsx` with `computeIncomeStatementWaterfall` and `corpIncomeBasis` so every line sums to `Net income, forecast` and reconciles cleanly to `Net income, last turn`.
- Surface issuer-arrears and changed-holdings notes on `Bond coupon income` and `Difference from forecast` across CEO Office, Financials, and Overview, and keep `recordedRevenueSplit` on its single recorded turn when non-operating inflows exceed tax.
