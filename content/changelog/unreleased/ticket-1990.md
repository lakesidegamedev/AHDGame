---
date: 2026-12-14
title: Paginate stock exchange listings and parallelize sector detail queries
summary: >-
  The Market stocks tab now fetches paginated, sorted, and filtered pages from
  the stock exchange endpoint instead of downloading the entire uncompressed
  exchange snapshot, and sector detail pages run independent database reads in
  parallel.
# Free text. What the change was about: economy, elections, balance, corporations.
tags: [performance, markets, corporations]
# How big this change is, which sets how it is grouped in the release post.
# One of: major | minor | patch | hotfix
badges: [patch]
# Which part of the codebase moved. Any of: backend | frontend | fullstack | engine
areas: [fullstack]
---

## What changed

- Added server-side pagination, sorting, search filtering, NPP filtering, and `summary=1` totals to `GET /api/stock-exchange` while keeping `preview=` and unpaginated callers intact.
- Updated `StocksPanel`, `StockList`, and `MarketHub` exchange comparison to request paginated 50-row pages and summary totals rather than the full exchange snapshot.
- Parallelized independent MongoDB queries across `getCorporationSectorDetail` and its context, operations, extraction, plants-tier, and market-action loaders, and eliminated duplicate `gameConfig` reads.
