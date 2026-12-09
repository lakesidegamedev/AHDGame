---
date: 2026-12-09
title: Reduce closing report database reads
summary: End-of-turn economic and approval reports load less data while preserving the figures they publish.
tags: [performance, snapshots]
badges: [patch]
areas: [engine]
---

## What changed

- Approval and metric history share one telemetry context lookup. Approval also reuses loaded leadership records and rereads only ratings and exhaustion needed for follow-up.
- Economic vital signs load smaller commodity, ownership, reconciliation, and entry-funnel records and read the world preset once.
- Metric history reads metric values without their trend and baseline metadata.
