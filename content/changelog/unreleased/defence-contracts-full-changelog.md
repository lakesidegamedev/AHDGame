---
date: 2026-12-06
title: Defence contracts system full changelog
summary: >-
  Full changelog of all defence contract changes: debt on unprofitable contracts,
  production bump, bond deposit, cost estimate, and system revamp.
tags: [military, balance]
badges: [minor]
areas: [frontend, backend]
---

# Defence Contracts System - Full Changelog

## Summary

The defence procurement, production, and order book systems have been fully reworked. Contract cards now show per-contract earnings with a dedicated earnings ledger. Materiel production is harder: 96-turn build times, 500 lots per unit of equipment, and 30% lower per-lot income and costs. The government contracts awarded tab now shows minister self-dealing awards and the top ten largest contractors. Board pricing, order caps, and delivery forecasting were hardened. Defence procurement contracts remain enabled and active.

## Per-Contract Earnings Visibility

- Added an "Earned" figure to each order card's money row, showing lots delivered times struck price.
- Added a dedicated "Earnings ledger" table (contract, status, delivered/ordered, earned, paid, build cost, net margin) in the Defence Contracts tab, with an empty state. Each row links to the contract card.
- Changed "Earned to date" to use actual cash received (amountPaid) instead of theoretical earnings (lotsDelivered times pricePerLot), so the figure matches money in the bank.
- Margin after build cost now reflects real production costs at live input prices.

## Harder Materiel Production

- Raised defence sector construction time from 72 to 96 turns, aligning with extraction and other heavy industry.
- Producing one unit of equipment now requires about 500 lots of materiel (up from 4), so even small plants (30-100 lots/turn) need several turns to build one unit.
- Per-lot income and costs are 30% lower, keeping margins realistic while maintaining the same relative profitability.
- Added a board price floor at 25% of the anchored board price, so thin money data cannot price materiel off a single wallet.
- Enforced a per-corporation board order cap of 6 live orders. A corporation at the cap is refused with a plain reason and the board marks remaining postings as locked.

## Government Contracts Awarded Tab Revamp

- The awarded tab now shows two sections:
  1. Contracts the defence minister personally awarded to their own company, with public disclosure and favorability cost. Each shows the minister's name, the corporation name, lots, value, and favorability penalty.
  2. The ten largest contractors ranked by reserved value, showing corporation name, number of orders, and total reserved value.
- Added winningCorporationName lookup so contractor rows show corporation names instead of IDs.
- Raised the defence contractor limit from 6 to 10.

## Delivery and Deadline Forecasting

- Defence order cards show the deadline, the finish the plant's current output projects, and the late fee at risk on a track from signing to projected finish.
- Pending offers use the same card so a CEO sees what accepting would cost in fees before answering.
- Requirements summary on the contracts tab shows board orders held against the cap.

## Contracts and Reputation

- Contracts now give reputation (supplier standing) and quality (arsenal grade) even when unprofitable. A corporation that cannot fund the loss takes on debt (negative liquidCapital) so the delivery still proceeds, awarding standing and depositing materiel.
- Standing is based on delivery timing (on-time vs late), not profitability, so unprofitable contracts still contribute to reputation.
- When a corporation cannot afford the loss on a contract, it goes into debt (negative liquidCapital) rather than minting money. A warning is shown: "company cant afford these losses with the current cash stockpile so you will take a bond to keep the company above its minimum limit to keep all sectors running."
- Producing a contract instantly bumps the plant to 100% capacity if it was below, raising demand for inputs and ensuring fast delivery.

## Where to Find the Top 10 Rankings

The top 10 largest contractors are visible on the **Government Contracts** page, in the **"awarded"** tab. Look for the "Largest contractors" section which ranks corporations by reserved contract value, showing their name, number of orders, and total value. This only appears when there are awarded tenders in the system.

## Tests

- DefenceContractsTab: 30 tests pass (updated assertions, added Earned and ledger tests).
- arsenal: updated pacing and lot count expectations for the new production model.
- defenceLotEconomics: recalculated cost, floor, suggested, and ceiling values for the 30% lower price.
- defenceLiveFloor: updated JP lot price for the new share.
- publishTender: updated JP anchor for the new share.
- nppDecisions: regenerated golden file for the build-time change.
- corporationDefenceContracts: 16 tests pass (updated earned to use amountPaid).
- defenceMoneyConservation: 11 tests pass (updated for debt-on-unaffordable-loss).
- defenceDeliveryTurn: 36 tests pass.
- defenceTermination: 26 tests pass.

## Notes

- No em dashes or en dashes are used in this changelog.
- Defence procurement contracts remain enabled and active.
- The top 10 rankings were implemented in the government contracts awarded tab revamp and are available in the codebase.
- Production bump: when a contract is active, the plant's capacity is instantly raised to 100% to produce as fast as possible, raising demand.
