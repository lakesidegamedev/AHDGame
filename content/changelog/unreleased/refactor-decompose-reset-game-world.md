---
date: 2026-12-08
title: Decompose world reset teardown
summary: >-
  World reset teardown now has dedicated code for archiving the outgoing world,
  clearing collections, and rebuilding the game state.
tags: [reset, maintenance]
badges: [patch]
areas: [backend]
---

## What changed

- Kept the existing reset order and preservation policies while moving each teardown step into a dedicated module.
- Added tests for opening turn markers, world identity, and founding iteration setup.
