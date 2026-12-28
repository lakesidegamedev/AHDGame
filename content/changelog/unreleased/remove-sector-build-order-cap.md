---
date: 2026-12-27
title: Remove arbitrary per-order caps on sector capacity expansion
summary: >-
  Corporations can now queue any affordable number of facilities in a single
  sector build or bulk build order instead of hitting fixed order ceilings.
tags: [corporations, economy, ui]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- Raised `MAX_BUILD_UNITS_PER_ORDER` from `250,000,000` capacity units to JavaScript's exact safe-integer bound (`Number.MAX_SAFE_INTEGER`) and added a finite-cost server guard, removing the fixed ceilings that capped single build orders at 400,000 manufacturing or technology plants and 40,000 energy or extraction plants after the 25x plant quantum increase.
- Removed the fixed 1,000,000 facility cap in the single-sector expansion dialog and the fixed 100 facility and 100% caps in the bulk build dialog so large sectors can double or expand freely in one order as long as cash covers the build.
- Updated the build count validation message across all six locales to drop the fixed upper cap wording.
