---
date: 2026-12-05
title: Per-contract earnings visibility and a harder defence sector
summary: >-
  Defence contracts now show per-contract earnings (lots delivered times struck price) against
  build cost and cash received, in both the order card and a dedicated earnings ledger. Defence
  sector construction also takes longer, matching heavy and sited industry.
tags: [balance, military, ui]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- `src/components/corporation/OrderBookCard.tsx`: added an "Earned" figure to the per-card money row.
- `src/components/corporation/DefenceContractsTab.tsx`: added a dedicated "Earnings ledger" table (contract, status, delivered/ordered, earned, paid, build cost, net margin).
- `src/lib/constants/capacityEconomyTables.ts`: raised defence sector construction time from 72 to 96 turns.
- `src/components/corporation/DefenceContractsTab.test.tsx`: updated the "SEE" assertion to account for the ledger's plant label.

---
