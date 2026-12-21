---
date: 2026-12-21
title: Prevent turn stalls in advertising clearing and worker memory restarts
summary: Fixes turns getting stuck on multi-turn product advertising clearing batches, container heap watchdog restarts, producer cash overdraws, and held-turn status indicators.
tags: [turns, economy, infrastructure]
badges: [patch]
areas: [engine, backend, frontend]
---

## What changed

- Bounded product advertising clearing batches and deferred sub-ULP micro-credits so accumulated payables never exceed database document size limits or reject valid payouts.
- Updated the worker heap watchdog to detect container memory limits automatically and drain cleanly at phase boundaries on soft thresholds before reaching emergency exit ceilings.
- Allowed producer market overdraw isolation to recover buyer overdrafts thrown during closing cash computation.
- Surfaced held-turn status clearly in the public status endpoint, status bar, and admin controls instead of spinning indefinitely on processing.
