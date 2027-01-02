---
date: 2027-01-02
title: Repealing an embargo now lifts it
summary: >-
  A signed repeal lifts every embargo it covers. Before, it only worked if the
  goods and direction matched the original law exactly.
tags: [trade, legislation, bugfix]
badges: [patch]
areas: [backend]
---

## What changed

- Lifting trade in both directions now also ends an import-only or export-only
  embargo, and lifting all goods ends embargoes on single goods.
- Lifting one direction of a two-way embargo keeps the other direction in force.
- Repeals already signed count. Canada's embargo on US imports ends, as its
  Fair Relations Act intended.
