---
date: 2026-12-11
title: Smooth inflation cycles to annual horizons and fix ON RRP M2 unwind spikes
summary: >-
  Eliminated phantom broad-money growth spikes when Overnight Reverse Repo balances unwind, moved ON RRP cooling to a direct policy-pressure channel, smoothed V2 inflation and consumer expectations into 36-48 turn cycles, and extended the Central Bank outlook horizon to 12 turns.
tags: [economy, central-bank, inflation, balance]
badges: [patch]
areas: [engine, backend, frontend]
---

## What changed

- **ON RRP broad-money accounting and policy transmission:** Annualized M2 growth in `snapshotMoneySupply` is now measured on unsterilized broad money (`m2 + overnightRepoBalance`) over a preferred 24-turn half-year lookback (falling back to 12 turns on younger worlds). Unwinding sterilized ON RRP cash back into circulating M2 no longer registers as phantom money printing, while active ON RRP sterilization applies direct, bounded anti-inflation pressure (up to -2.50 pp at the 35% cap) inside `computeToolkitPolicyPressurePp` that returns cleanly to 0 on unwind.
- **Smoother 36-48 turn inflation cycles:** Calibrated V2 inertia (`0.68` with proportionally scaled `0.035` mean reversion), per-turn delta caps (`0.75 pp` below 12% CPI, `1.5 pp` up to 30%, gradual deflation recovery cap), slower adaptive consumer expectations (`0.06` / `0.11` learning rates), damped upward expectations feedback, and moderated upside Capex shortage/commodity/M2 convexity so economies avoid rapid 12-turn whipsaws while keeping deflation traps sticky and true hyperinflation reachable under sustained monetary/fiscal recklessness.
- **12-turn Central Bank outlook:** Extended the default policy-hold baseline projection on the Central Bank page and `EconomicTrendsChart` from 6 turns to 12 turns so committees see a full quarter ahead.
