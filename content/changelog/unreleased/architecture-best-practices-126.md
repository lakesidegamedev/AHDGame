---
date: 2026-12-29
title: Tighter module boundaries, type safety, and structured API logging
summary: Shared domain helpers moved out of turn internals, dozens of unsafe type casts were replaced with typed code, and API routes switched to structured logging.
tags: [maintenance]
badges: [patch]
areas: [backend, frontend]
---

Internal code structure and static safety checks were tightened without changing gameplay behavior.

- Shared parliament, legitimacy, party influence, stock exchange, and turn history types and helpers now live in shared library modules so app code and UI components no longer reach into turn internals or import from app routes.
- Over forty double type casts were replaced with direct types, narrowed interfaces, explicit normalization, and runtime checks.
- API routes switched from raw console logging to the shared structured logger, keeping sensitive account-link error details out of logs.
