---
date: 2026-12-10
title: Check readiness before routing traffic
summary: Health probes distinguish a running server from one ready to serve the game, and cron scheduling requires explicit production ownership.
tags: [operations, reliability]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- Add a bounded database readiness probe and report stale turn completion separately.
- Guard cron scheduling by its configured owner and alert when a stale turn lock is abandoned.
