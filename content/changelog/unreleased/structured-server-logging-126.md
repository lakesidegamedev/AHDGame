---
date: 2026-12-29
title: Migrated server modules from raw console calls to structured logger
summary: Replaced 148 raw console calls across 127 server-only backend and simulation modules with the shared structured logger for consistent tags and automatic redaction.
tags: [refactor]
badges: [patch]
areas: [backend]
---

Several backend and simulation modules still logged directly with `console.*`, bypassing shared component tags and sensitive-value redaction.

- Migrated 148 server-side `console` calls across 127 `src/lib/` and `src/simulation/` modules to `@/lib/observability/logger`.
- Kept non-fatal best-effort warnings at warning level so they do not flood error tracking, while genuine operational failures capture to Sentry via `logger.error`.
- Removed redundant `Sentry.captureException` calls immediately following `console.error` in `committedTurnReporting.ts`, `postTurnScans.ts`, and `turnFastMode.ts`.
- Lowered the `hygieneRatchet` console baseline from 251 to 103 (-148 calls).
