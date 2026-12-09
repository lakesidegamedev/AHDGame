---
date: 2026-12-09
title: Replace double casts across game systems
summary: Use typed database reads, settlement receipts, and UI inputs across 35 files.
tags: [refactor, typescript]
badges: [patch]
areas: [fullstack]
---

## What changed

- Use explicit types for legacy records, database updates, chart data, and archived saves.
- Lower the double cast baseline for all 35 files in this batch.
