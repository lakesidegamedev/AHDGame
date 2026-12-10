---
date: 2026-12-10
title: Transfer subsidiary investment holdings and bundle bond payoff into group mergers
summary: >-
  Removes the investment-holdings merger blocker by transferring absorbed
  subsidiaries' held shares, bonds, index fund units, and IMF receivables to
  the surviving corporation on completion, and folds subsidiary bond payoff
  directly into the parent's upfront merger cost.
tags: [corporations, subsidiaries, bonds]
badges: [minor]
areas: [backend, frontend]
---

- Subsidiary group mergers now transfer the absorbed company's investment
  holdings (shares in other corporations, held sovereign and corporate bonds,
  index fund positions, and IMF receivables) to the surviving corporation when
  the merger completes, instead of blocking initiation or aborting mid-merge if
  an NPP caretaker buys bonds during the integration window.
- Outstanding bonds on an absorbed subsidiary are now rolled directly into the
  parent's upfront merger cost in the Merge Companies modal and retired
  automatically when the merger starts, eliminating the separate pre-merge bond
  payoff blocker (with a subsidiary-cash-first fallback when parent cash alone
  is short, while keeping IMF-managed bonds protected).
- Added upfront validation for circular ownership loops, cross-currency bank
  loans, conflicting construction-loaned sites, encumbered parent cash, and
  in-progress group transitions so merges fail before charging fees instead of
  aborting on settlement turn.
- Cleaned up open share orders, listings, and offers targeting the absorbed
  corporation when its shell closes, and batched investment-holding transfer
  writes for turn performance.
