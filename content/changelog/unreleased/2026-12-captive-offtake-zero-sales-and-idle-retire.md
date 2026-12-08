---
date: 2026-12-08
title: Fixed captive suppliers incrementing zero-sales streaks and losing capacity to idle retirement
summary: Coalesced producer settlement now reads internal deliveries from raw producer results before resetting zero-sales streaks, and idle capacity retirement honors captive offtake so vertically integrated plants stop shrinking by 3.6% per turn.
tags: [economy]
badges: [patch]
areas: [backend]
---

## What changed

- Fixed a regression in coalesced producer settlement (`sectorTailFields`) where `fundedReceiptOf(producer, 0)` stripped `products` before calling `offtakeUnits`, causing 100%-captive mines, mills, and power plants (`soldUnits === 0`) to increment `producerZeroSalesTurns` every turn.
- Updated `idleRetireSectorShare` (and both its physical preparation and decommissioning-grant callsites) to include `internalDeliveredUnits` when `producerCaptiveDeliveryStage >= 1` and clear stale zero-sales streaks on non-mothballed plants with prior-turn captive offtake, halting spurious `-3.6%/turn` capacity erosion and decommissioning grants on the first turn after deploy.
- Guarded the AI funded zero-sales mothball pass (`pushFundedZeroSalesMothballs`) with the same captive-offtake check so AI-owned 100%-captive plants with stale pre-deploy streaks are not mothballed before settlement resets their counters.
