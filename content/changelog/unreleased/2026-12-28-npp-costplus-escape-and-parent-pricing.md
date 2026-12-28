---
date: 2026-12-28
title: Fix NPP below-market cost-plus trap and allow parent CEOs to price managed subsidiaries
summary: AI-run corporations no longer trap themselves in cost-plus pricing when their cost-plus quote sits below live market prices, and controlling parent CEOs can now override sector pricing on AI-run managed subsidiaries with 48-turn AI protection.
tags: [economy, corporations, pricing, subsidiaries]
badges: [minor]
areas: [backend, frontend]
---

## What changed

- **NPP below-market cost-plus escape:** `decideNppSectorPricing` now compares each sector's cost-plus quote against live market unit prices (`sectorCostPlusToMarketRatio`) and exits cost-plus back to market pricing whenever cost-plus quotes below 95% of market while demand holds (including on group-supply subsidiaries). Sectors genuinely defending negative margins in cost-plus now step their markup upward instead of stalling at 0%, and sector pricing now evaluates plant-specific strategy outputs rather than the generic sector default.
- **Parent CEO subsidiary pricing:** Controlling parent CEOs can now set sector pricing posture, mode, and automatic stance on AI-run managed subsidiaries through the Operations tab on the sector page and `POST /api/corporations/[id]/sectors/[sectorId]/pricing`. Parent-directed pricing is stamped on the sector and shielded from the subsidiary's AI manager for 48 turns.
