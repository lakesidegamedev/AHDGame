---
date: 2026-12-14
title: Preserve own-site and group-priority supply under home-country-first and sell-outside-first
summary: High-priority own-site and intra-group supply reservations now clear before home-country-first open-market passes, and sell-outside-first deferral now applies only to the flagged commodity lane.
---

## Player notes

- Parent corporations and formalized subsidiary groups using group-priority supply no longer have their own-site or sister-subsidiary supply bought out by domestic open-market orders, nor do their factories buy external inputs while leaving their own plants unsold.
- Enabling "sell outside first" on one sector (such as media or vehicles) now defers only that corporation's orders for that same commodity instead of pushing all of its other inputs behind the rest of the market.

## Developer notes

- Added Phase 0b in `prepareSettleProducerMarket` (`rules.ts`), `settle_bin.rs`, and `settle.rs` so `priority > 1` named `supplierOfferId` reservations clear before Phase 1 state-first freight and Phase 1b `homeCountryFirst`, while protecting any remaining unsettled `quantityGroup` reservations from Phase 1/1b preemption.
- Scoped `sellOutsideFirst` deferral (`isOutsideFirstOrder` / `outside_first_lanes`) to `(accountId, commodity, book)` instead of `accountId`, and aligned Phase 1/1b skipping with lane-scoped deferral.
- Rebuilt `rust/producer-market-wasm/pkg/producer_market_wasm_bg.wasm` and `rust/producer-market-napi/pkg/producer_market_napi.linux-x64-gnu.node` in lockstep.
