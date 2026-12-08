---
date: 2026-12-08
title: Remove unused components and internal helpers
summary: Remove unreferenced UI components, seed preview types, a crisis loader, and board governance helpers.
tags: [maintenance, dead-code]
badges: [patch]
areas: [backend, frontend]
---

## Developer notes

- Remove four unused UI components, unused seed preview types, and an unused crisis loader.
- Remove twelve board governance helpers with no runtime, test, or script callers.
- Keep dynamically loaded country modules, worker entrypoints, and files referenced by browser verification scripts.
