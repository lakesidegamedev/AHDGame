---
date: 2026-12-14
title: Use one spendable national treasury
summary: >-
  Corporate taxes now reach the same account used for government payments.
  The national budget separates the cash available now from annual revenue,
  spending and the projected surplus or deficit.
tags: [economy, budget, treasury]
badges: [patch]
areas: [engine, frontend]
---

## What changed

- Countries with a Cabinet treasury now use that account for operating tax, public orders and refunds, tariff and levy receipts, reserve transfers, deposit insurance and advertising fallback payments.
- Remaining cash in an older account moves to the active treasury once. This leaves existing debt, tax rates and spending authority in place.
- The budget page, public budget data and balance checks use the same spendable cash figure.
