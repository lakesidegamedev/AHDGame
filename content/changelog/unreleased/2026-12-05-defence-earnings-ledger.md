---
date: 2026-12-05
title: Defence contracts now show what they earned, and producing materiel is harder
summary: >-
  Each defence contract card shows how much it has earned so far, and the contracts tab
  gained an earnings ledger that compares earned, paid, build cost and net margin per
  contract. Defence sector construction now takes 96 turns instead of 72, and producing one
  unit of equipment now requires about 500 lots of materiel instead of 4. Each lot is priced
  so a unit's total materiel bill is about 16% lower than before, and a 20% contract uplift
  lifts the supplier's target margin from 15% to 25%. That higher price buys fewer lots per
  turn, so a unit now takes about 1.98 turns of procurement instead of 1.65. Defence
  procurement contracts remain enabled and active.
tags: [military, balance]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- `src/components/corporation/OrderBookCard.tsx`: added an "Earned" figure to the per-card money row.
- `src/components/corporation/DefenceContractsTab.tsx`: added a dedicated "Earnings ledger" table (contract, status, delivered/ordered, earned, paid, build cost, net margin).
- `src/lib/constants/capacityEconomyTables.ts`: raised defence sector construction time from 72 to 96 turns.
- `src/lib/military/arsenal.ts`: producing one unit of equipment now requires ~500 lots of materiel instead of 4. A lot is calibrated so 500 of them cost about 16% less than the old four-lot load, and board order sizes scale with the smaller lot. Contract prices add a 20% supplier uplift: build cost rises about 5% and the target margin moves from 15% to 25%. At the current procurement budget that buys about 20% fewer lots per turn, so a unit now takes about 1.98 turns instead of 1.65.
- `src/lib/military/procurementBoard/rules.ts`: added a board price floor (25% of reference price) so thin money data cannot price materiel off a single wallet.
- `src/lib/military/procurementBoard/sign.ts`: enforced a per-corporation board order cap (6 orders).
- `src/components/corporation/DefenceContractsTab.test.tsx`: updated assertions and added Earned/ledger tests.
- `src/lib/turn/npp/__fixtures__/nppDecisions.golden.json`: regenerated for the build-time change.

## Why

Players had no visibility into per-contract earnings; the ledger makes the money trail auditable.
Longer build time and 500 lots per unit make producing materiel a real investment, not a quick click.
Pricing the smaller lot in step keeps a unit's total materiel bill about 16% below the old one instead of multiplying it. Suppliers front the commodity bill and a bond before delivery, so the contract uplift pays for that working capital. The trade-off is slower equipment delivery: about 1.98 turns per unit at the current procurement budget instead of 1.65.
The price floor and order cap prevent market manipulation on thin boards.
Defence procurement contracts remain enabled and active.
