---
date: 2026-12-01
title: Opt-in milestone-plateau demand scale ramp with M2 conservation and kill switches
summary: >-
  Added an opt-in M4 milestone-plateau demand scale ramp that unifies public
  procurement, household spending power, fiscal scaling, and wide-economy
  tapering behind capacity-coupled circuit breakers while keeping broad money
  strictly conserved.
tags: [economy, market]
badges: [minor]
areas: [engine]
---

## What changed

- Added an opt-in `producerDemandScaleRampStage` (`0` = off / hard kill switch, `1` = shadow measure, `2` = active) plus `producerDemandScaleRampPaused` (soft freeze kill switch), `producerDemandScaleRampMax` (default `0.25`), `producerDemandScaleRampPlateaus` (default `[0.01, 0.05, 0.1, 0.25]`), `producerDemandScaleRampHoldTurns` (default `12`), and `producerDemandScaleRampConserveM2` (default `true`).
- Unified all four demand-scale throttles behind one per-country capacity-coupled scale (`demandScale`) guarded by four independent circuit breakers (price heat, shortage breadth, physical labor/extraction walls, and sector solvency / household wallet overhang) and 12-turn green-streak milestone plateau gates.
- Funded household spending-power top-ups as conserved double-entry transfers from `centralBanks.externalBroadMoney` to state household wallets (`ΔM2 = 0`, guarded against pool overdraft, crash-retry idempotent) with automatic household bank deposit sweeps returning excess cash to the banking pool.
