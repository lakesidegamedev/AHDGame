---
date: 2026-12-08
title: Structured logging on critical server paths
summary: Turn processing, elections, achievements, crises and integration failures now use structured component logging for easier diagnosis.
tags: [observability, logging]
badges: [patch]
areas: [backend, engine]
---

## What changed

- Migrated 165 raw console calls across 14 critical server modules to the shared logger, retaining component context and error details.
- Preserved single exception capture on turn and cron failure paths and retained GitHub response status details as structured context.
- Lowered the console hygiene baseline for the migrated modules.
