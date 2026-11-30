---
date: 2026-11-30
title: Keep household savings in step with bank transfers
summary: >-
  Household deposit and withdrawal quotes account for large bank balances.
  Savings balances update when the matching cash transfer settles.
tags: [economy, banking]
badges: [patch]
areas: [engine]
---

## What changed

- Quote household bank moves at the pool's available precision.
- Release the original quote on replay and publish only settled deposit changes.
