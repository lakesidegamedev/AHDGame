---
date: 2026-12-08
title: Replace explicit any types with domain contracts
summary: Strengthen type coverage across cash guards, portfolio views, maps, and seed helpers without changing game behavior.
tags: [typescript, refactor, hygiene]
badges: [patch]
areas: [fullstack]
---

## What changed

- Removed 56 explicit any annotations using typed database results, geometry types, and response interfaces.
- Lowered the explicit any hygiene baseline from 94 to 38 across the cleaned files.
- Preserved existing cash movement, map rendering, portfolio loading, and seed behavior.
