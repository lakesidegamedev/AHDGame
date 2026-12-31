---
date: 2026-12-30
title: Major party demotion warnings follow the world's real regions
summary: >-
  Party tier checks now count the regions a world actually has. In A World Divided
  that clears the false "Major party status at risk" warning from every major party.
tags: [politics, balance, interface]
badges: [patch]
areas: [backend]
---

## What changed

- Party tier graduation and demotion now measure against the regions seeded in the
  world instead of a fixed per-country table, so a world with fewer regions uses
  reachable thresholds.
- The false "Major party status at risk" warning clears on every affected major
  party in A World Divided, and parties in countries with no seeded regions no
  longer carry a stale warning.
