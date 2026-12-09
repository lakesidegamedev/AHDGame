---
date: 2026-12-09
title: Stronger typing for game data
summary: >-
  Seed data, database queries, and game rules use more precise types so the
  compiler can catch mismatches earlier.
tags: [maintenance, typescript]
badges: [patch]
areas: [backend]
---

## What changed

- Replaced double casts with typed database queries, narrower rule inputs, and validation for regional subsidy proposals.
