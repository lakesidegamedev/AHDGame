---
date: 2026-12-09
title: "Structured logging for cron and game systems"
summary: >-
  Cron jobs, elections, bill actions, singleplayer saves, and other game
  systems now report diagnostic details through the shared logger.
tags: [observability, logging]
badges: [patch]
areas: [backend, engine]
---

Migrated 136 console calls across 15 modules to structured logs with fields
for timings, counts, and identifiers. Cron exception reports retain their
Sentry job tags.
