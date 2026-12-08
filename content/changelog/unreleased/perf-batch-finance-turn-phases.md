---
date: 2026-12-08
title: Batch finance turn database work
summary: Finance turns use fewer database round trips to credit corporate bond placement proceeds and initialize missing budgets and insurance funds.
tags: [performance, banking, bonds, treasury]
badges: [patch]
areas: [engine]
---

## What changed

- Corporate bond placement proceeds load issuers together and publish their currency-specific credits in one batch.
- Treasury repairs missing country budgets with guarded batch inserts.
- Banking resolves insured caps for its currency cohort together and initializes missing insurance funds in one batch, preserving existing balances and caps.
- Removed obsolete finance loop allowances from the architecture baseline. Cash settlement receipts and contention retries retain their ordering and guards.
