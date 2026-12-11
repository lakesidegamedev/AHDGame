---
date: 2026-12-11
title: Add tiered emergency rate-cut caps for deflation and post-crisis normalization
summary: >-
  Central bank chairs, FOMC committees, and autonomous chairs can now cut policy rates by up to -3, -6, or -12 percentage points per move (with shortened cooldowns, quick-pick cut buttons, and waived aggressive-cut scrutiny) during deflation or when unwinding severely restrictive post-crisis rates.
tags: [economy, central-bank, monetary-policy]
badges: [patch]
areas: [engine, backend, frontend]
---

## What changed

- **Tiered emergency and post-crisis rate-cut caps (`maxCutDeltaFor`):** Added symmetric per-move cut caps (`-3.00 pp`, `-6.00 pp`, and `-12.00 pp`) alongside `maxHikeDeltaFor`, triggered by deep deflation (`inflationGap <= -3` / `-5`) or severe restrictive real-rate excess over neutral (`(prime - neutral) - inflationGap >= 6 / 10 / 20`). Ordinary and high-inflation regimes keep the existing `-1.75 pp` cut cap unchanged.
- **Shortened unwind cooldowns and scrutiny waiver:** `rateChangeCooldownFor` and `fomcMeetingIntervalFor` also shorten to 3 turns (at `+10 pp` restrictive excess) and 2 turns (at `+20 pp`), and the `+10` aggressive-cut scrutiny penalty is waived whenever the cut cap is widened for deflation or post-crisis normalization.
- **Quick-pick `Cut by` controls:** `PrimeRateCard` now displays `Cut by` preset buttons (`-0.75` up to `-12.00`) and a plain explanation whenever cut caps are widened, matching the existing `Hike by` controls.
