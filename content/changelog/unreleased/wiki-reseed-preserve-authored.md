---
date: 2026-11-30
title: Preserve player-written wiki pages during reseeds
summary: >-
  Wiki reseeds now verify that a page was originally created by the seeder and
  skip pages that change while the reseed is running.
tags: [wiki]
badges: [patch]
areas: [backend]
---

## What changed

- Preserve player and admin submissions when a new seed uses the same page slug.
- Skip pages with pending edits and report concurrent edits as skipped.
