---
date: 2026-12-17
title: Bank console includes older active household loans
summary: >-
  The Bank tab includes older loans that households are still paying off.
  The displayed balance and lending stance estimates use the whole active household book.
tags: [banking]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- Use all active household loans for the current charter when calculating the household book and outlook. Keep the recent loan list bounded.
