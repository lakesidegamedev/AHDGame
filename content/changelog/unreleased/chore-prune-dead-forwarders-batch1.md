---
date: 2026-12-08
title: Prune redundant seed module forwarders
summary: Seed callers now import country data directly from its canonical modules.
tags: [maintenance, seeds]
badges: [patch]
areas: [backend]
---

## What changed

- Removed 80 internal seed re-export files and updated their callers to use the canonical country modules.
- Lowered the forwarder hygiene baseline from 340 to 260 without changing other hygiene allowances.
