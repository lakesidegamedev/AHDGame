---
date: 2026-12-10
title: Close calls show the numbers that matter
summary: Currency trade previews follow the settlement rule, bank repayments show the amount due, small freight shortages stay visible, and policy effects are shown over a game year.
tags: [finance, freight, metrics, cabinet]
badges: [patch]
areas: [frontend, backend]
---

## Developer notes

- Share the source-wallet and destination-credit rounding rules between FX previews and settlement.
- Preserve the accepted limit price and show fractional shortfalls where they affect a player decision.
