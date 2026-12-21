---
date: 2026-12-21
title: Reconciled national commodity demand, importer pricing, and co-product warehouse caps
summary: Fixed missing government demand in national commodity ledgers, importer price ceilings during global surpluses, and runaway co-product inventory stacking.
tags: [economy, markets, commodities]
badges: [patch]
areas: [backend]
---

National commodity balances now read directly from the settled funded country books so government, military, and construction demand are included alongside corporate and household orders in both national pricing and flow snapshots.

Open importing countries on world-book commodities now price off their trade-inclusive balance and active world clearing price instead of domestic-only deficits, while embargoed or blockaded countries keep isolated scarcity pricing and active global shortages no longer drift downward toward stale low clearing asks.

Multi-product plants now cap excess unsold co-product warehouse stock and smoothly drain existing overhangs unless explicitly set to run full to stockpile, keeping market supply aligned with real production.
