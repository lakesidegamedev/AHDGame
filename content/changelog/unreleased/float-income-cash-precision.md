---
date: 2026-11-30
title: Settle public-float payouts from large pools
summary: >-
  Public-float dividend and bond coupon payouts use amounts the pool can
  debit. Turn recovery preserves the payout counters.
tags: [economy, banking]
badges: [patch]
areas: [engine]
---

## What changed

- Quote float payouts at the pool's available cash precision and preserve both yield counters when resuming a settled turn.
