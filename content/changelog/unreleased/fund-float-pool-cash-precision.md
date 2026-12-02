---
date: 2026-12-01
title: Settle fund trades at equity pool cash precision
summary: >-
  Fund purchases and sales can settle at the quoted price when a large equity
  pool needs to carry part of the payment separately.
tags: [economy, funds, banking]
badges: [patch]
areas: [engine]
---

## What changed

- Keep the full cash amount and share quantity on the original fund trade.
- Carry cash below the main balance increment on the same equity pool.
