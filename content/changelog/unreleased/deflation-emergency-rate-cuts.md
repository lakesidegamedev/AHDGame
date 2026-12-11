---
date: 2026-12-11
title: Emergency deflation rate-cut caps and realized-CPI deflation cooldowns
summary: >-
  Adds tiered emergency rate-cut caps for deflation spirals and post-crisis
  restrictive-rate unwinds, exempts crisis cuts from aggressive-cut scrutiny,
  and ensures deep realized deflation triggers shortened cooldowns even when
  expected inflation still lags positive.
tags: [central-bank, economy, inflation]
badges: [minor]
areas: [engine, backend, frontend]
---

## What changed

- Added tiered per-move cut caps (`maxCutDeltaFor`) mirroring the crisis hike tiers: `-3.00 pp` at `-4 pp` deflation (or when unwinding rates `10+ pp` above neutral once CPI is at/below target), `-6.00 pp` at `-6 pp` deep deflation (or unwinding rates `20+ pp` above neutral at/below target), and `-12.00 pp` when unwinding ultra-restrictive crisis rates (`16+ pp` above neutral) during deflation — shared across human chairs, government rate setters, FOMC motions, autonomous NPP chairs, and the Prime Rate card UI.
- Used the more deflationary of realized CPI and blended expected CPI (`effectiveDeflationGap`) for cut caps, deflation cooldowns (`3` turns at `-4 pp`, `2` turns at `-6 pp`), and emergency FOMC meeting cadence so lagging positive inflation expectations no longer mask active deflation spirals.
- Waived the `+10` aggressive-cut scrutiny penalty while widened deflation or restrictive-unwind cut caps are active, and added matching quick-pick `"Cut by"` buttons and explainer text on `PrimeRateCard`.
