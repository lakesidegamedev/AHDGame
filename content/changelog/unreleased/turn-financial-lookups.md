---
date: 2026-12-10
title: Reduce repeated financial lookups during turns
summary: >-
  Automated investment actions reuse the turn's accounting reference data.
  Equity sell pacing loads only the current turn number from the game clock.
tags: [finance, performance]
badges: [patch]
areas: [backend, engine]
---

## What changed

- Share the phase's bond-pool accounting snapshot with transactions on the same database.
- Fetch just the current turn number when checking a sale's pacing allowance.
