---
date: 2026-12-09
title: Cancel and accelerate subsidiary mergers, and fix 48-turn merger cooldown
summary: >-
  Added parent-CEO merger cancellation (with unspent financial-services advisory
  refunds), non-linear merger speedups down to 12 turns funded through extra
  financial-services advisory spend, and fixed the subsidiary merger cooldown so
  both merging corporations enforce a 48-turn cooldown.
tags: [corporations, subsidiaries, economy]
badges: [minor]
areas: [frontend, backend, engine]
---

## What changed

- Added **Cancel merger** on active subsidiary mergers from the Subsidiary Group overview. Cancelling clears the `-10` pts margin penalty immediately, applies no merger cooldown, refunds unspent future financial-services advisory turns to the parent, and keeps the `20%` regulatory filing fee, already-delivered advisory turns, and any settled minority cash buyouts intact.
- Added **Integration speed** (both at merger initiation and mid-merger via **Speed up**) to compress merger duration down to a `12`-turn minimum (`24` -> `12` turns standard, `36` -> `12` turns for two-bank consolidation) by buying extra `financial_services` advisory capacity on an increasingly steep convex curve (`100%` of the speedup surcharge routes into `financial_services` demand).
- Fixed the subsidiary merger cooldown bug where putting a recently merged corporation in the **Absorb** (`from`) slot bypassed the cooldown. Lowered the per-corporation merger cooldown to `48` turns (`48` hours), enforced it on both merging companies, and displayed active cooldowns on the Group roster and merge selectors.
- Fixed a 1-turn offset on restructuring advisory schedules (`turn + 1 .. turn + duration`), allowed stock-for-stock mergers into private subsidiaries when the merged design lists publicly with a ticker, and added atomic concurrency guards against duplicate submissions.
