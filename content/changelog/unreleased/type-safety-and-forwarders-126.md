---
date: 2026-12-29
title: Tighter TypeScript types and fewer legacy module forwarders
summary: Twenty unsafe double casts were replaced with typed queries, shared response contracts, or narrow runtime checks, and fifteen legacy re-export forwarder files were removed.
tags: [maintenance]
badges: [patch]
areas: [backend, frontend]
---

Several backend and frontend modules still used `as unknown as` type assertions or routed imports through single-line compatibility re-export files.

- Replaced 20 double casts across server modules, API routes, and client components with typed collection queries, shared response types, narrower parameter contracts, and runtime guards (`doubleCastRatchet` lowered from 39 to 19).
- Removed 15 legacy module forwarder files and pointed all importers in `src/` and `scripts/` directly at their canonical modules (`hygieneRatchet` forwarders lowered from 32 to 17).
- Tightened validation on cabinet military command updates so command enum fields match the stored domain type directly.
