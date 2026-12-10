---
date: 2026-12-10
title: Check production configuration before the turn worker starts
summary: >-
  The turn worker checks required database, session and scheduler settings before it starts running turns.
tags: [operations, turns]
badges: [patch]
areas: [backend]
---

## What changed

- Apply the same required startup checks to the production web server and dedicated turn worker.
- Log when retention is disabled on the worker, while the web server continues to report integration status.
