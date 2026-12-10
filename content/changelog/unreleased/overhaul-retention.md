---
date: 2026-12-10
title: Verify retention archives and report database growth
summary: >-
  The daily retention job verifies private R2 archives before deleting eligible
  records. Admin health and the daily digest report collection document counts,
  storage use, and free space on the MongoDB disk.
tags: [operations, database]
badges: [patch]
areas: [fullstack]
---

## What changed

- Archive primary snapshots older than a configurable window, which defaults to 90 days. Preserve tied latest corporation history rows and tied earliest portfolio history rows.
- Alert operators when production retention is disabled, its archive destination is missing, or database growth or free disk space crosses a configured threshold.
- Keep action logs in MongoDB for lifetime achievements, onboarding, recaps, and account erasure. Regular full-database backups still include these logs.
