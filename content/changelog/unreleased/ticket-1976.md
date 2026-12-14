---
date: 2026-12-14
title: Group supply deliveries now clear across states and open borders
summary: >-
  Corporate group supply now actually pairs sellers with buyers across state lines
  and open international borders during live market clearing, while enforcing
  seller capacity and buyer cash budgets across slices.
tags: [corporations, freight, logistics]
badges: [patch]
areas: [backend]
---

## What changed

- Fixed cross-state and cross-border group supply pairing during live market clearing so group suppliers can serve affiliate sites in other states and open-trade countries.
- Preserved local-only group allocation for services and configurations without freight, and enforced seller unit and buyer cash limits across state slices and country clearing books.

## Developer notes

- `coordinationSlices` now retains sellers that have a valid `groupSupplyLaneQuote` when `freight` (or serialized `laneQuotes`) is present, folding remote `committedUnits` into remaining seller capacity without draining the buyer state's local pool.
- `coordinateGroupMarket` deducts prior `reservedBySeller` allocations across slices and `coordinateGroupBook` caps total goods + freight spend against buyer `cashAvailableAnchor`.
- `computeClearingFactors` coordinates freight-enabled commodities once across country books so buyers in non-producing countries are reached without double-allocating sellers, and `buildGroupSupplyContext` treats `lookups.tradeRoutes === null` (open modern-world trade) as open foreign routes.
- Closes #1976.
