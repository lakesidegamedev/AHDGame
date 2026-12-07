---
date: 2026-12-07
title: Government contracts leaderboard now covers every award
summary: >-
  The awarded tab's contractor leaderboard and minister disclosures were built from only
  the ten tenders on the current page, and they sat above the tab bar. They now cover
  every awarded contract in the country, rank contractors by the value of the contracts
  they actually signed, and sit inside the awarded tab under its filters.
tags: [military, government-contracts, frontend]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- `src/lib/governmentContracts/queries.ts`: the awarded tab reads every awarded tender in the country, joins it to the defence or extraction contract it created, and returns the top ten contractors by signed value plus the minister disclosures. Legacy awards without a stored winning corporation are resolved through their contract.
- `src/components/governmentContracts/GovernmentContractsBoard.tsx`: the leaderboard, minister disclosures and charts moved out of the page-level block above the tab bar and into the awarded tab below its filters. They render even when the current page has no rows, and the charts use the country-wide award history.
- `src/lib/governmentContracts/types.ts`: added the awarded summary and leaderboard view types.
- `src/lib/governmentContracts/queries.test.ts` and `src/components/governmentContracts/GovernmentContractsBoard.test.tsx`: cover ranking across awards that are not on the current page, signed value instead of the reserved ceiling, legacy award resolution, and the section order under the tabs.

## Why

A leaderboard that only sees the current page changes value and order every time a player pages through awards, and awards without a stored winner dropped out of it entirely. Ranking by the signed contract value rather than the tender's reserved ceiling makes the numbers mean what the heading says. The sections also rendered above the tab bar, where they were easy to miss on the awarded tab.
