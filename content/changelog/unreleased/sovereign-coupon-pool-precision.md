---
date: 2026-11-30
title: Pay sovereign coupons into large bond pools
summary: >-
  Sovereign coupons can settle even when the bond pool balance is too large
  to store the full credit in one increment. The pool keeps and carries the
  smaller remainder.
tags: [economy, bonds, banking]
badges: [patch]
areas: [engine]
---

## What changed

- Preserve the original Treasury debit and split the pool credit into spendable cash and a cash remainder when necessary.
- Include the remainder in pool balance snapshots. Existing pool documents start with a zero remainder.
