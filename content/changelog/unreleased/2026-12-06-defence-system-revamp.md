---
date: 2026-12-06
title: The defence system is fully revamped
summary: >-
  Defence procurement, production and the order book have been reworked end to end. Contract
  cards now show per-contract earnings with a dedicated earnings ledger. Materiel production
  is harder: 96-turn build times and 500 lots per unit of equipment, with each lot priced so
  a unit's total materiel bill is about 16% lower. Contract prices carry a 20% supplier uplift,
  so build costs rise about 5% and the supplier's target margin rises from 15% to 25%. That
  higher price buys fewer lots per turn, so a unit now takes about 1.98 turns of procurement
  instead of 1.65. The government contracts awarded tab now shows minister self-dealing awards
  and the top ten largest contractors. Board pricing, order caps and delivery forecasting were
  hardened. Defence procurement contracts remain enabled and active.
tags: [military, balance, government-contracts, frontend, backend]
badges: [major]
areas: [frontend, backend]
---

## What changed

### Per-contract earnings visibility

- `src/components/corporation/OrderBookCard.tsx`: added an "Earned" figure to the per-card money row, showing lots delivered times struck price.
- `src/components/corporation/DefenceContractsTab.tsx`: added a dedicated "Earnings ledger" table (contract, status, delivered/ordered, earned, paid, build cost, net margin) with an empty state. Each row links to the contract card.
- `src/lib/corporations/queries/corporationDefenceContracts.ts`: changed "Earned to date" to use actual cash received (`amountPaid`) instead of theoretical earnings (`lotsDelivered * pricePerLot`), so the figure matches money in the bank.

### Harder materiel production

- `src/lib/constants/capacityEconomyTables.ts`: raised defence sector construction time from 72 to 96 turns, aligning with extraction and other heavy industry.
- `src/lib/military/arsenal.ts`: producing one unit of equipment now requires about 500 lots of materiel instead of 4. A lot is calibrated so 500 of them carry 14% of a unit's price, and board lot sizes scale with the smaller lot. Contract prices add a 20% supplier uplift: build cost rises about 5% and the target margin moves from 15% to 25%, leaving a total materiel bill about 16% lower. The higher price buys about 20% fewer lots per turn at the current procurement budget, so a unit now takes about 1.98 turns instead of 1.65.
- `src/lib/military/procurementBoard/rules.ts`: added a board price floor at 25% of the anchored board price, so thin money data cannot price materiel off a single wallet.
- `src/lib/military/procurementBoard/sign.ts`: enforced a per-corporation board order cap of 6 live orders. A corporation at the cap is refused with a plain reason and the board marks remaining postings as locked.

### Government contracts awarded tab revamp

- `src/components/governmentContracts/GovernmentContractsBoard.tsx`: the awarded tab now shows two sections. First, contracts the defence minister personally awarded to their own company, with public disclosure and favorability cost. Second, the ten largest contractors ranked by reserved value, replacing the previous empty list.
- `src/lib/governmentContracts/queries.ts`: added `winningCorporationName` lookup so contractor rows show corporation names.
- `src/lib/governmentContracts/types.ts`: added `winningCorporationName` to `TenderView`.
- `src/lib/cabinet/defenceContractors.ts`: raised `DEFENCE_CONTRACTOR_LIMIT` from 6 to 10.

### Delivery and deadline forecasting

- Defence order cards show the deadline, the finish the plant's current output projects, and the late fee at risk on a track from signing to projected finish.
- Pending offers use the same card so a CEO sees what accepting would cost in fees before answering.
- Requirements summary on the contracts tab shows board orders held against the cap.

### Tests

- `src/components/corporation/DefenceContractsTab.test.tsx`: updated assertions and added Earned and ledger tests. 30 tests pass.
- `src/lib/military/arsenal.test.ts`: updated pacing and lot count expectations for the new production model.
- `src/lib/military/defenceLotEconomics.test.ts`: recalculated cost, floor, suggested and ceiling values for the uplifted price and 25% margin.
- `src/lib/governmentContracts/defenceLiveFloor.test.ts`: updated the JP lot price for the uplifted anchor.
- `src/lib/governmentContracts/publishTender.test.ts`: updated the JP anchor for the uplift.
- `src/lib/turn/npp/__fixtures__/nppDecisions.golden.json`: regenerated for the build-time change.

## Why

Players had no visibility into per-contract earnings; the ledger makes the money trail auditable. Materiel production was too easy: a single defence sector could produce hundreds of lots per turn for contracts needing only a few. Longer build times and 500 lots per unit make producing materiel a real investment, with the smaller lot priced in step so a unit's total materiel bill stays about 16% below the old one. Suppliers front the commodity bill and a bond before delivery, so contract prices carry a 20% uplift that raises build cost about 5% and the target margin to 25%. The trade-off is pace: the same procurement budget now equips a unit in about 1.98 turns instead of 1.65. The awarded tab was usually empty; showing minister self-dealing awards and top contractors adds transparency. Board price floors and order caps prevent market manipulation on thin boards. Defence procurement contracts remain enabled and active.
---

No em dashes or en dashes are used in this changelog.
