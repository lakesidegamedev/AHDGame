---
date: 2026-12-11
title: Stock-holding retail redesign, conglomerate scope surcharge, and direct supply contracts
summary: >-
  Adds the Retail V2 switch replacing pass-through retail with stock-holding
  stores, differentiated local and e-commerce formats, specialist vs generalist
  trade-offs, a conglomerate scope surcharge, and direct CEO-to-CEO supply
  contracts.
tags: [economy, corporations, retail, supply-contracts]
badges: [major]
areas: [engine, fullstack]
---

## What changed

- Added the **Retail V2** admin market switch (`gameConfig.retailV2Enabled`, default off) to toggle stock-holding retail and the conglomerate scope surcharge directly without a rollout timer.
- Added portable stock-holding retail rules where stores carry consumer-only inventory (Food, Consumer goods, Electronics) with a 1-turn restock lag, pay format-specific fixed and freight inputs, and compete on shelf price, assortment focus, and shopper trust. Industrial and service commodities continue trading direct with zero retail penalty.
- Added specialist vs generalist merchandising trade-offs, national chain scale for multi-state stores, automatic perishable food stock cover caps, and a conglomerate scope surcharge wired into live turn preparation when Retail V2 is enabled.
- Wired live turn settlement behind `retailV2Enabled`, reconciled stock-holding store shelf ledgers, and CEO API routes for retail site configuration, producer retail wholesale pool toggles, and live direct contract counterparty lookup.
- Added automatic-first Retail CEO Office site controls with 4 quick playbooks (Specialist Grocer, Discount Food Chain, One-Stop Superstore, National E-Commerce), added a direct CEO-to-CEO supply contracts desk in the CEO Office supporting exact-unit and `% of output` commitments, and removed the old Supply Offer Board.
- Added an 18-scenario headless retail simulator and interactive local viewers for verifying shocks, freight surges, specialist vs e-commerce competition, Aldi national chains, and the Retail CEO Office.
