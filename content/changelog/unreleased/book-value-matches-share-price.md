---
date: 2026-12-31
title: Book value and P/B now match the share price
summary: >-
  A company's page values its sites the same way its share price does, and counts plants
  that are still being built.
tags: [corporations]
badges: [patch]
areas: [frontend]
---

The book value on a company's page judged each site on a single turn of profit, so one bad turn could make P/B jump. It now uses the average of recent turns, and never less than the plants cost, which is what the share price has used all along. Money already paid for unfinished plants has its own line. Share prices have not changed.
