---
date: 2026-12-15
title: Reduce repeated work in the producer market
summary: Plants can share supplier rankings during a turn, and large market receipts take fewer passes to save.
tags: [corporations, economy]
badges: [patch]
areas: [backend]
---

## What changed

Plants in the same corporation reuse supplier rankings when their products,
markets and eligible suppliers match. Each plant still gives preference to
nearby suppliers. Production planning reuses reservation IDs across trials.
The turn worker packs receipts in smaller batches to avoid encoding rows again
at storage boundaries.
