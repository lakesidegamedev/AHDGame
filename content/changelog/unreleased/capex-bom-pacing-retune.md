---
id: capex-bom-pacing-retune
date: 2026-12-14
title: Rebalance capex pacing, capital-goods BOMs, live price damping, and speedup tracking
severity: minor
audience: players
areas: [engine, backend]
tags: [economy, corporations]
---

## What changed

- **Faster mega-project pacing and Phase 2 alignment:** Softened the logarithmic build-duration slope from `0.25` to `0.08` with a `2.0x` maximum duration multiplier, aligned the shortage speedup floor, and removed the remaining flat 25 facilities/turn ceiling from Phase 2 (`material_v1`) orders.
- **Full capex circulation on calendar builds:** Calendar build orders now circulate 100% of `costPaidAnchor` back into capital-goods demand across their build window (while explicit zero-budget conversion orders remain zero-demand), eliminating the 25-80% dominance-fee money sink on both in-flight and new builds.
- **Rebalanced sector BOMs:** Restored vehicle and fleet demand across all 15 sector BOMs (including real estate, media, retail, healthcare, chemical industries, financial, and technology), balanced freight and industrial energy weights, and trimmed raw timber shares to stay aligned with extraction rebalancing.
- **Dampened live BOM price index:** Applied square-root damping and tighter `[0.7x, 2.5x]` bounds to `sectorBomLivePriceIndex` so enabling live BOM pricing reflects relative commodity scarcity without multiplying build prices 4x-12x on mature worlds.
- **Preserved `acceleratedFromTurn` on funded turns:** Funded turn settlement now writes `acceleratedFromTurn` alongside `accelerated: true` so the UI and turn diagnostics accurately report the original completion turn.
