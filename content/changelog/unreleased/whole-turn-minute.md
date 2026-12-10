---
date: 2026-12-10
title: Speed up producer market turns and receipt cleanup
summary: >-
  Producer markets do less work during each turn. The game also reads less data
  when it loads market results and clears expired receipts.
tags: [economy, performance]
badges: [patch]
areas: [backend, engine]
---

## What changed

- Skip own-stock checks for orders whose buyers have no stock on that market.
- Look up current-turn results directly and fetch the fields commodity pricing uses.
- Limit valuation reads to the index funds being processed.
- Check receipt chunk IDs through their index during cleanup.
