---
date: 2026-12-24
title: Charge corporate bond coupon tax on coupons actually received
summary: On treasury-cash-ledger worlds, corporate bond coupon tax uses coupon cash actually received last turn, including coupons credited to a chartered bank reserve book, so unpaid issuer arrears are not taxed. The company accounts projection uses the same receipts basis.
tags: [economy, corporations, taxes]
badges: [patch]
areas: [backend]
---

Changes the corporate bond coupon tax base on `treasuryCashLedgerEnabled` worlds from accrued coupon entitlement to coupon cash actually received last turn, and includes coupons credited to a chartered bank reserve book in the settled coupon income figure. The turn charge and income-statement projection now share `src/lib/corporations/rules/bondCouponTax.ts`. Legacy accrued-basis worlds are unchanged.
