---
date: 2026-12-23
title: Vertically integrated companies keep running through temporary cash dips
summary: Internal deliveries that have no external sale on the same row now count at last turn's market clearing price when checking whether a run pays for itself.
tags: [economy, corporations]
badges: [patch]
areas: [backend]
---

## What changed

When a company's cash fell sharply (for example after a bond matured), the sales-advance check valued 100% internal deliveries at zero whenever no external units sold on the same row and captive pricing was off. Meanwhile the sister plants consuming those goods counted them at full market clearing cost, which made profitable vertically integrated companies look unprofitable on paper and cut their output down to cash on hand. Expected run revenue now falls back to last turn's lane clearing price for internal deliveries without a captive or realized price, so profitable integrated runs stay funded while keeping closing cash bounded by real sales.
