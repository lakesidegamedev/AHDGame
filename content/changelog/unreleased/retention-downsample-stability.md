---
date: 2026-12-15
title: Preserve older history chart samples
summary: >-
  Repeated history cleanup preserves older fund and political chart samples
  while reducing the detail of newly aged history.
tags: [charts, history, retention]
badges: [patch]
areas: [backend]
---

## What changed

- Preserve existing older chart points during the transition to a stable six-turn sample.
- Archive newly aged rows in bounded batches and verify each archive before removing rows or marking retained points as covered.
- Report partial archive failures and reserve database compaction for explicit maintenance requests.
