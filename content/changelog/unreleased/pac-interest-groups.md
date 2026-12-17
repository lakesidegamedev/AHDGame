---
date: 2026-12-17
title: PACs, interest groups, and disclosed lobbying
summary: Players and corporations can fund political groups, buy disclosed campaign ads, and offer campaign funds to sway federal bill votes. Established, party, union, and player-chartered groups share one public ledger, dollar-weighted leadership votes, and scrutiny limits.
tags: [politics, corporations, economy, campaigns]
badges: [minor]
areas: [backend, frontend, engine]
---

## What changed

- Players can found and join interest groups. A player belongs to one group at a time.
- Corporations can make one-time gifts to multiple groups or set one group as a recurring target donation each turn.
- Contributions give dollar-weighted voting power to players and corporations. Lobby heads for player and established groups are changed by a rolling member vote. Party and union sponsored PACs follow their current sponsor leadership.
- A lobby head can set a disbursement slider. Incoming receipts are paid pro rata to player donors only; corporations never receive disbursements.
- Established PACs, party-sponsored PACs, and union-sponsored PACs receive money from aligned NPP corporations. Established groups seed in the United States.
- PAC managers can buy disclosed support or oppose campaign ads using the campaign targeting price and rules. Per-race spending caps, action budgets, and scrutiny restrictions apply.
- Lobby heads can offer conditional escrow or upfront campaign funds to NPP and player legislators on federal bills. Offers are tied to one named ballot and settle against its final recorded vote after that ballot closes. Breaking an upfront pledge damages the lobby relationship and reduces future sway.
- The public bill page shows all lobbying offers, and the group page shows donors, voting power, membership, leadership votes, and the full ledger.

## Developer notes

- Install PAC indexes in existing worlds, settle turn payouts and receipts together, and cap payouts at available group cash.
- Conditional offers settle only against the final vote map of the ballot they named, never across chambers or override ballots.
- Sponsored PAC heads follow the current party chair or vice chair, or the current player union owner; member head votes apply only to independent groups.
