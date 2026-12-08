---
date: 2026-12-07
title: Fixed live household opening balances and extraction weighting in the demand ramp
summary: Live producer turns now use real household wallet balances instead of phantom 3x wage seeds for bank deposits and spending-power caps, and weight extraction ceiling telemetry by active capacity value.
tags: [economy]
badges: [patch]
areas: [backend]
---

## What changed

- Live producer turns now seed `householdOpening` from each household wallet's persisted pre-move balance (`producerEconomyAccounts`) rather than falling back to `3x` planned wages, stopping false bank-deposit drains and spending-power cap lockouts in plant-heavy states.
- Crash-retry opening snapshots now persist per-wallet balances alongside per-country totals so retries reproduce the exact pre-move household balances.
- M4 demand-scale ramp `extractionCeilingFactor` is now weighted by each active extraction sector's pre-haircut active value added so small unspecialized miners in partial-deposit states cannot trip `physical_supply_wall` severe overheat while national extraction capacity is unconstrained.
