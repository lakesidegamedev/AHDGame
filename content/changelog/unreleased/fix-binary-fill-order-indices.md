---
date: 2026-12-14
title: Map compacted binary fill order slots during trade replay
summary: Producer trade replay and electricity reporting now map binary fill order indices through the omitted-template remap so settlement close no longer reads past compacted receipt orders.
tags: [economy, corporations]
badges: [patch]
areas: [backend]
---

## Developer notes

- Moved `rustBinaryReceiptOrderIndices` next to `rustBinaryFillViews` in `producerQuotes.ts` (re-exporting from `wideEconomyRules.ts`) and resolved binary fill order slots through it inside `forEachProducerTradeFlowIndexed` and `unavailableElectricityReport`.
