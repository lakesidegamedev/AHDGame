---
date: 2026-12-14
title: Material-gated corporate capex with closed-loop BOM escrow (Phase 2)
summary: >-
  Added an opt-in admin toggle for material-gated corporate construction where
  newly placed cash-funded build orders freeze physical BOM quantities, escrow
  live material costs plus a 15% contingency buffer, buy real commodities in
  market clearing, deliver capacity strictly from cleared inputs, and refund
  unused escrow on completion.
tags: [corporations, economy, admin]
badges: [minor]
areas: [fullstack]
---

## What changed

- **Material-gated build orders (`materialCapexEnabled`, opt-in):** When enabled in Admin > Economy > Market, newly placed cash-funded corporate builds (player build, player founding, NPP reinvestment and founding, and SOE growth capex) freeze their physical commodity bill of materials at order placement and immediately escrow 100% live BOM cost plus a 15% contingency buffer. Existing in-flight orders and bank-financed builds remain on calendar delivery and continue following the 24-turn live BOM ramp.
- **Closed-loop market clearing and water-filling allocation:** Active `material_v1` orders post physical unit requests into each country's investment buyer orders with zero extra solver orders. After market clearing, cleared commodities are distributed back via max-min fair water-filling so small builds are never starved by megaprojects.
- **Two-tier BOM progress and zero-zombie completion:** Core materials gate physical capacity delivery while ancillary inputs smoothly pace delivery between 80% and 100%, guaranteeing orders cannot stall indefinitely on minor inputs. Capacity delivered on Turn T produces on Turn T+1.
- **Escrow refunds, overdue cancellation, and top-ups:** Leftover contingency buffer automatically refunds back to `corporations.liquidCapital` (or back to the owning National Treasury for Treasury-funded SOE growth grants) upon order completion via idempotent money moves. Stalled or overdue `material_v1` orders remain cancellable (refunding 100% of remaining unspent material escrow plus 75% of undelivered non-material fees) and accept cash escrow top-ups (`action: "topUp"`) if a price spike pauses funding.

## Developer notes

- Added portable pure rules in `src/lib/corporations/rules/materialCapex.ts` and turn-engine shell helpers in `src/lib/turn/corporation/materialCapexTurn.ts`.
- Added `GameConfig.materialCapexStage` and `materialCapexStartTurn` with reset and projection contracts, plus frozen `materialCapexClosing` snapshots for crash-recovery idempotency in `settlement.ts`.
- Refs #8929.
