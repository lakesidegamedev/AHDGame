---
date: 2026-12-08
title: Reduce API document reads for region, election, bot and currency routes
summary: Add explicit MongoDB field projections to 25 API routes while preserving their response fields and permission checks.
tags: [performance, api, mongodb]
badges: [patch]
areas: [backend]
---

## What changed

- Region checks, justice actions, election metadata, Discord bot lookups and currency trades load the fields their handlers and helpers consume.
- Sector reads retain realized revenue, capacity and host currency inputs so rankings and market shares keep the same results.
- The region document response retains every declared State field with an exhaustive projection.
- Remove the 25 route exceptions from the API read projection baseline.
