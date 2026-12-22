---
date: 2026-12-21
title: Add single-turn resilience rehearsal regression gate
summary: Adds a deterministic rehearsal suite covering bounded advertising clearing backlogs, cgroup RSS watchdog limits, closing producer cash overdraws, and Stage 2 stamped plan recovery.
tags: [turns, testing]
badges: [patch]
areas: [engine]
---

## What changed

- Added a deterministic single-turn resilience rehearsal suite run in CI (`src/lib/turn/turnResilienceRehearsal.test.ts`).
