---
date: 2026-12-25
title: Prevent trace supply-gate noise from locking demand-scale plateaus
summary: >-
  Demand-scale plateau verification now tolerates tiny sub-tripwire brake noise
  (up to 0.15) and steps back by one turn on mild amber caution instead of
  wiping an entire plateau streak to zero on a single-resource blip.
tags: [economy]
badges: [patch]
areas: [engine]
---

## What changed

- Demand-scale plateau green-turn checks and calm capacity catch-up now tolerate trace sub-tripwire `brakeHeat` up to `0.15` (well below the `0.50` tripwire), preventing a single raw resource dipping slightly below 95% fill from permanently freezing a country at a demand-scale ceiling during a broad commodity surplus.
- Mild sub-tripwire caution (`0.15 < brakeHeat < 0.50`) now steps the plateau hold streak back by 1 instead of resetting accumulated turns to 0, while active tripwires (`brakeHeat >= 0.50`), pauses, deflation freezes, and red non-heat gates still reset the streak to 0.
