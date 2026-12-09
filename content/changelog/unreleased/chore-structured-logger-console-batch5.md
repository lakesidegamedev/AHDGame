---
date: 2026-12-09
title: Structured logging for server diagnostics
summary: Server routes, election processing, and turn systems now record diagnostic context through the shared logger.
tags: [observability, logging]
badges: [patch]
areas: [backend, engine]
---

Replaced 94 console calls across 38 server modules with structured logs and lowered the console hygiene baseline.
