---
date: 2026-12-09
title: Replace explicit any types across game code
summary: Strengthen type checking for API responses, database operations, seed routines, and maps.
tags: [typescript, refactor, hygiene]
badges: [patch]
areas: [fullstack]
---

## What changed

- Replaced 34 explicit any annotations across 27 source files with domain types, typed API responses, and runtime narrowing.
- Removed the corresponding entries from the explicit any baseline.
