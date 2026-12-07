---
date: 2026-12-07
title: Subsidiary group restructuring, bank consolidation, and terminal UI overhaul
summary: >-
  Redesigned the Subsidiary Group page to match the Corporation terminal UI,
  surfaced unformalized majority-controlled subsidiaries, and added timed
  subsidiary mergers (stock-for-stock or cash buyout with same-currency bank
  consolidation), bidirectional sector transfers, subsidiary focus switching,
  and 80/20 financial-services advisory fee routing.
tags: [corporations, subsidiaries, banking, economy]
badges: [minor]
areas: [frontend, backend, engine]
---

## What changed

- Rebuilt `/corporation/[id]/group` using AHD's native Corporation terminal components (`FiguresGrid`, `DenseSection`, `NoticeStrip`, `DenseTable`) and surfaced unformalized majority-controlled subsidiaries directly in the roster with a one-click `Formalize` action.
- Added timed subsidiary mergers (`24` turns, or `36` turns when consolidating two active same-currency bank charters) with a choice of Stock-for-Stock share rollover or Cash Buyout (`+10%` freeze-out premium), plus a resulting-corporation designer for subsidiary-to-subsidiary mergers.
- Added same-currency Bank Charter Consolidation so two active banks in the same currency can merge balance sheets, re-key loans, savings, depositor pointers, and sovereign bond lots, and retire bilateral interbank loans.
- Added bidirectional timed sector transfers (`12` or `18` turns, separate `24`-turn cooldown) and parent-initiated subsidiary specialization switching (`72`-turn cooldown, `-10` pts margin for `24` turns).
- Routed `80%` of upfront restructuring fees into conserved per-turn `financial_services` market demand across the transition window, with the remaining `20%` paid as a regulatory filing fee to the federal treasury.
