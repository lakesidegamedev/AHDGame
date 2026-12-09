---
date: 2026-12-09
title: Add automatic architecture and build budgets
summary: Catch new dead code, import cycles, duplicate code, and client bundle growth in CI.
tags: [architecture, ci, performance]
badges: [patch]
areas: [backend]
---

## Developer notes

- Track unused production code and dependencies with Knip using Next.js and worker entry points.
- Ratchet circular imports, API route and page counts, large static JSON imports, unreferenced admin routes, and duplicate code against the current tree.
- Block new client imports of large JSON and database repositories. Check the compiled client JavaScript against 2 MiB per chunk and 25 MiB in total.
