---
date: 2026-12-14
title: Keep international dues and aid transfers out of inflation
summary: >-
  Paying dues into an international fund or moving aid to a treasury no longer changes the money growth used for inflation on its own.
tags: [economy, central-bank, inflation]
badges: [patch]
areas: [engine, frontend]
---

## What changed

- Broad money (M2) still includes international organization balances. Central banks exclude unspent funds on both dates when measuring growth, including across shared currencies.
- Payments to households and businesses still count when they receive the money.
