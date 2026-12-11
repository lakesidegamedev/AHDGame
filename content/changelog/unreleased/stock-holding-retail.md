---
date: 2026-12-11
title: Stock-holding retail redesign, conglomerate scope surcharge, and direct supply contracts
summary: >-
  Replaces pass-through retail with stock-holding stores, differentiated local
  and e-commerce formats, specialist vs generalist trade-offs, a conglomerate
  scope surcharge, and direct CEO-to-CEO supply contracts backed by a 48 to 96
  turn rollout.
tags: [economy, corporations, retail, supply-contracts]
badges: [major]
areas: [engine, fullstack]
---

## What changed

- Added portable stock-holding retail rules where stores carry consumer-only inventory (Food, Consumer goods, Electronics) with a 1-turn restock lag, pay format-specific fixed and freight inputs, and compete on shelf price, assortment focus, and shopper trust. Industrial and service commodities continue trading direct with zero retail penalty.
- Added specialist vs generalist merchandising trade-offs, national chain scale for multi-state stores, automatic perishable food stock cover caps, and a conglomerate scope surcharge (`conglomerateScopeStage`, default off) wired into live turn preparation.
- Wired live turn settlement (`stockRetailStage`, default off, 48 to 96 turn rollout), reconciled stock-holding store shelf ledgers, and CEO API routes for retail site configuration, producer retail wholesale pool toggles, and live direct contract counterparty lookup.
- Added automatic-first Retail CEO Office site controls with 4 quick playbooks (Specialist Grocer, Discount Food Chain, One-Stop Superstore, National E-Commerce), added a direct CEO-to-CEO supply contracts desk in the CEO Office supporting exact-unit and `% of output` commitments, and removed the old Supply Offer Board.
- Added an 18-scenario headless retail simulator and interactive local viewers for verifying shocks, freight surges, phase-in rollouts, Wyoming boutique vs e-commerce, Aldi national chains, and the Retail CEO Office.
