---
date: 2026-12-31
title: Commodity market pages now share cached world data within each turn
summary: Public commodity detail pages ran full uncached world scans on every load, causing slow responses and database pool timeouts when several requests overlapped.
tags: [economy, markets, performance]
badges: [patch]
areas: [backend]
---

Commodity market pages now share cached, turn-keyed world market totals and sector snapshots across concurrent requests, with write invalidation whenever sectors change. This keeps overlapping traffic from exhausting the web database pool and eliminates the resulting timeouts on public commodity routes.
