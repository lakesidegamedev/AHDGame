---
date: 2026-12-14
title: Sector-specific capex BOMs, sublinear build pacing, fee separation, and 24-turn live BOM pricing
summary: >-
  Reworked corporate capacity expansion with distinct capital-goods bills of
  materials per sector, sublinear build duration scaling with per-site
  throughput caps, separated non-material dominance fees from physical material
  demand, fair-share capex clearing, and an admin-gated 24-turn live BOM build
  pricing ramp.
tags: [corporations, economy, ui]
badges: [minor]
areas: [fullstack]
---

## What changed

- **Sector-specific bills of materials (BOMs):** Each of the 15 operating sector types now draws its own 5-6 commodity capital-goods mix when building capacity (for example, technology and finance draw electronics and software, real estate draws construction services, building materials, and timber, and logistics and construction draw heavy vehicles, steel, and building materials with zero construction self-dependency).
- **Sublinear build pacing and site throughput caps:** Build durations now scale logarithmically with order size and enforce a 25 facilities/turn physical site cap (37.5/turn under emergency shortage acceleration) while accounting for in-flight orders on the same site. Fixed the base duration inversion where telecom and real estate built slower than heavy industry.
- **Separated non-material fees from physical material demand:** Dominance and financing surcharges stay in the non-material fee leg instead of generating phantom steel and construction demand on the commodity market.
- **24-turn live BOM pricing ramp (admin-gated):** Added an opt-in Market Config toggle (`capexLiveBomEnabled`) that smoothly blends build material costs toward live host-market BOM prices over 24 turns while fading out the legacy cost-of-living proxy.
- **Fair-share capex clearing and Build dialog breakdown:** Construction buyers now clear domestic sellers first and share scarce world supply pro rata alongside public buyers, and the Expand Sector dialog shows dynamic paced build durations, physical material spend vs. policy/financing fees, and the itemized sector BOM.

## Developer notes

- Added portable pure rules in `src/lib/corporations/rules/capexBom.ts` and `src/lib/corporations/rules/capexPacing.ts`, plus batched live-price loading in `src/lib/corporations/capexLiveBom.ts`.
- Persisted `SectorBuildOrder.materialBudgetAnchor` and staged `GameConfig.capexLiveBomStage` / `capexLiveBomStartTurn` with full reset and projection coverage.
- Refs #8929.
