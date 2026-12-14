---
date: 2026-12-14
title: Bonds tab loads one page at a time
summary: The Bonds tab now opens reliably: it fetches a page of issues instead of the whole bond book, and very high yields stay readable on a phone.
tags: [bonds, market, performance]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- `/api/bonds` takes `type`, `defaulted`, `available`, `search`, `sort`, `sortDir`, `page` and `pageSize` (default 25, capped at 100) and returns `totalCount`, `page`, `pageSize`, `totalPages` and per-tab `counts` alongside the rows. The full listing was thousands of rows and the response carries `no-transform`, so it shipped unencoded and stalled the tab.
- `BondTable` renders the page it is given; `BondsPanel` owns the query state and refetches on tab, defaulted, availability, search, sort and page changes.
- Deep-discount series quote six-figure yields; the Yield cell caps the rendered figure so one row cannot widen the table past a phone screen.
