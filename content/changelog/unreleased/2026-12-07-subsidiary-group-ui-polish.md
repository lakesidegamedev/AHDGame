---
date: 2026-12-07
title: Subsidiary group ledger UI alignment, cadence toggle, and commodity flow table
summary: >-
  Wrapped the Subsidiary Group page in CorpLedgerProvider, cleaned up roster
  action buttons so rows never wrap or show ineligible controls, rebuilt the
  Financials comparison tab with proper left/right alignment and the native
  Per turn / Daily / Annual segmented toggle, and upgraded Internal Supply
  commodity flows with internal-share bars and structured cross-state haul tables.
tags: [corporations, subsidiaries, ui, supply-chain]
badges: [minor]
areas: [frontend]
---

## What changed

- Wrapped `/corporation/[id]/group` in `CorpLedgerProvider` and aligned all four tabs (`Overview`, `Financials & comparison`, `Subsidiary direction`, and `Supply chain`) with the Corporation page's `DenseSection`, `SmallButton`, `Segmented`, `FiguresGrid`, and `NoticeStrip` components.
- Sorted the parent corporation first in the Group roster, tightened row metadata, removed ineligible action buttons (`Move`/`Focus` on partial-ownership or parent rows), and kept row actions on a single non-wrapping line.
- Rebuilt `GroupFinancialComparison` with left-aligned company names, right-aligned monospace numbers, `Th` built-in sorting, and the Corporation page's `Per turn | Daily | Annual` and currency `Segmented` toggles (scaling flows by `1` / `24` / `48` turns while keeping balances unscaled).
- Replaced the unformatted plain-text `Own cross-state hauls` dump and flat commodity table in `InternalSupplyPanel` with a scannable commodity flow table showing visual internal-share bars (`DataBar`), market links, filter pills (`Internal` / `All` / `Cross-state`), expandable per-commodity haul routes, and a structured cross-state hauls table.
