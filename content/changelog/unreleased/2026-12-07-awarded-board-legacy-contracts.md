---
date: 2026-12-07
title: Legacy government contracts count on the awarded board
summary: >-
  The Top contractors leaderboard now counts contracts signed before public tenders, so
  existing awards no longer disappear from the government contracts board.
tags: [government-contracts, frontend, backend]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- `src/lib/governmentContracts/queries.ts`: the awarded board summary now reads the country's defence and extraction contracts directly and adds the ones that carry no tender, instead of walking awarded tenders alone. A country whose contracts all predate tenders no longer gets an empty summary.
- `src/lib/governmentContracts/queries.test.ts`: covers a country whose leaderboard consists only of legacy contracts, including the public self-dealing disclosure.

## Why

Contracts signed before public tenders exist as contract rows with no tender, so a leaderboard built only from awarded tenders showed nobody. Ranking now covers every signed contract in the country.

Affects: defence contractors and anyone reading the government contracts awarded tab. Read-only display of already-signed contract values; no award, price or economy rule changes.
