---
date: 2026-12-07
title: Prevent M4 demand-scale ramp stalls during disinflation
summary: >-
  Moderate caution brakes in the national demand-scale ramp now pause upward
  gliding instead of reversing demand at -4% per turn, while severe overheating
  guarantees proportional cooling and calm capacity losses still step down to
  target. Fill-rate, shortage, and wallet thresholds were tuned for broad
  disinflation, and countries without complete regional employment ledgers now
  glide conservatively within the first plateau.
tags: [economy]
badges: [patch]
areas: [backend]
---

## What changed

- `src/lib/market/producerMarket/rules/demandScaleRamp.ts`:
  - Scoped caution hysteresis to `min(prevScale, calmTarget)` when `brakeHeat > 0` so moderate caution tripwires hold scale steady without blocking multi-turn downward convergence after a calm capacity loss.
  - Enforced proportional cooling in `maxUp` whenever `severeOverheat > 0` (up to `-4%/turn`) and tapered upward steps to `0` by `brakeHeat >= 0.5`, guaranteeing cooling even when installed capacity keeps `rawTarget` above `prevScale`.
  - Aligned inflationary `fillShortageHeat` onset with the `0.85` plateau-unlock floor (`0.85 -> 0.70`), relaxed disinflationary fill (`0.80 -> 0.60`) and shortage-breadth (`max(0.35, ema + 0.12)`) thresholds when `medianPriceDrift <= 0`, and raised `walletHeat` onset from `2.3` to `2.7` turns (`allGatesGreen` aligned at `<= 2.7`).
  - Allowed countries with incomplete regional labor ledgers (`laborCoverage < 1`) a bounded `0.35x` glide capped at the first milestone plateau (`1%`) while keeping full labor coverage required to unlock higher plateaus.
- `src/lib/market/producerMarket/rules/demandScaleRamp.test.ts`: added unit and multi-turn regression coverage for caution holds, calm capacity losses, above-target severe overheating, disinflation fill/shortage smoothing, and incomplete-labor bounded gliding.
