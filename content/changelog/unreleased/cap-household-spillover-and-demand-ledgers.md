---
date: 2026-12-01
title: Cap household spillover to unsold supply and exclude it from demand ledgers
summary: >-
  Household substitution orders now skip lower demand-curve steps, cap per-lane
  volume to affordable unsold stock, raise their spend-group cap cleanly, and
  are excluded from first-choice demand ledgers and shortage detectors.
tags: [economy, markets, households]
badges: [patch]
areas: [engine]
---

## What changed

- Same-turn household spillover now ignores lower demand-curve discount steps, raises sibling `spendGroup` caps alongside spilled top steps, and water-fills per-lane spillover up to actual affordable unsold supply so near-full markets no longer spike on substitution overflow.
- Downstream demand ledgers, reachable books, shortage-growth pressure, and wider-economy shortage detectors exclude `spilloverRequestedUnits` from first-choice demand and cap credited first-choice deliveries per order before summing a lane.
