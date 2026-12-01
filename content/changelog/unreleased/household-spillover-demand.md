---
date: 2026-12-01
title: Correct household spillover demand and price signals
summary: >-
  Household substitution orders respect the stock available at affordable prices.
  Supply and demand charts distinguish these orders from first-choice demand.
tags: [economy, markets]
badges: [patch]
areas: [engine]
---

## What changed

- Count each household demand ladder once when finding unspent shopping budgets.
- Cap substitution orders to affordable unsold supply and exclude them from first-choice shortage signals.
