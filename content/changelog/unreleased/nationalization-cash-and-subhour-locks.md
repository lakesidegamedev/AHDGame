---
date: 2026-12-15
title: Clearer nationalization cash balances and safer background market ticks
summary: >-
  The nationalization screen now displays spendable Treasury cash alongside the
  signed fiscal balance in the active currency, while background market ticks
  and local rate-limit buckets avoid overlapping work or unbounded memory growth.
tags: [nationalization, markets, reliability]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- Nationalization displays spendable Treasury cash alongside the signed fiscal balance using the country's live currency.
- Half-hour and quarter-hour market/campaign ticks claim an explicit sub-hour world lock and pass shared database and clock snapshots.
- The local rate-limit bucket store bounds active entries with least-recently-used eviction and bounded expiry scans.
