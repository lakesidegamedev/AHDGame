---
date: 2026-12-08
title: "Batch more turn processing database operations"
summary: >-
  The turn processor groups database work for UK party conferences,
  international organizations, extraction contracts, foreign exchange orders,
  caucus taxes, and state admissions.
tags: [performance]
badges: [patch]
areas: [engine]
---

## What changed

- Grouped conference scheduling and transitions, organization founding, contract
  housekeeping, foreign exchange lookups and mail, caucus member debits, and
  state admission setup into fewer database commands.
