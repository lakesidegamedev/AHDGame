---
date: 2026-12-14
title: Prevent market and scrollable table screen-reader headers from expanding mobile viewport width
summary: >-
  Fixed a horizontal overflow bug on phones where the Stocks and Bonds market tables and other horizontally scrollable tables stretched the page layout and shrank visible content to a narrow strip.
tags: [ui, mobile, market]
badges: [patch]
areas: [frontend]
---

## What changed

- Added `relative` positioning to `<th>` elements containing `<span className="sr-only">` inside `overflow-x-auto` tables across `StockList`, `BondTable`, `HoldingsTables`, `CorporationPortfolioView`, `BankingHubClient`, `GeneralTicketsTable`, `WhiteHouseClient`, `RegionalBreakdown`, and `AdministrationTable`.
- Without a positioned `<th>`, Tailwind's `position: absolute` `.sr-only` text resolved against the initial containing block at the rightmost column's X offset (for example `790px` on Stocks and `587px` on Bonds), expanding `documentElement.scrollWidth` past `360px` and shrinking the mobile layout viewport even though the table wrapper had `overflow-x-auto`.
