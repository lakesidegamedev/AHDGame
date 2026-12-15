---
date: 2026-12-15
title: Faster corporation and market overview loading
summary: Corporation details and the market overview now fetch independent data in parallel.
tags: [corporations, markets, performance]
badges: [patch]
areas: [backend]
---

## Developer notes

- Overlap corporation detail and market overview reads while keeping financial visibility and commodity price cap handling intact.
- Batch API access log writes and stream abuse scan results in bounded batches.
