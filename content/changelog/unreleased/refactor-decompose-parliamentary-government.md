---
date: 2026-12-09
title: "Parliamentary government code reorganized"
summary: >-
  Parliamentary seat counts, government formation, and confidence votes now
  have separate modules with focused coverage for their rules.
tags: [government, refactor]
badges: [patch]
areas: [engine]
---

The turn processor still uses the same rules for seating prime ministers,
counting votes, and resolving confidence motions. The calculations can now
be tested independently of database updates and notifications.
