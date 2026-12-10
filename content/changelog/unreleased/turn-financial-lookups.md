---
date: 2026-12-10
title: Reduce repeated financial lookups during turns
summary: >-
  Automated investment actions reuse the turn's accounting reference data and
  load only the clock value when they need the current turn.
tags: [finance, performance]
badges: [patch]
areas: [backend, engine]
---

## What changed

- Share the phase's bond-pool accounting snapshot with transactions on the same database.
- Fetch just the current turn number for clock-only lookups.
