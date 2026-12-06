---
date: 2026-12-06
title: Defence contracts split by arm with small orders for small plants
summary: >-
  The corporation defence tab now has arm tabs for ground, naval, air, rocket, marine and
  space work, a table breaking orders and earnings down by arm, and new summary figures for
  open order value, margin share and late deliveries. The requirements board also posts small
  equipment: one posting in three buys a cheap platform in short lots, so a small plant can
  take government work without a capital ship's tranche.
tags: [military, frontend, balance]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- `src/components/corporation/DefenceContractsTab.tsx`: arm tabs filter the requirements board and the order book; added a contracts-by-arm table and summary figures for open order value, margin share, completed orders and late orders.
- `src/lib/military/procurementBoard/programmes.ts`: added small equipment programmes across every arm, from trucks and radios to patrol boats, trainers and sounding rockets.
- `src/lib/military/procurementBoard/rules.ts`: every third posting is now sized for a small plant, using the cheapest platform in the arm and capped at an eighth of a legacy buy.
- `src/lib/military/procurementBoard/rules.test.ts`: covers the small-order share and the small platform in every arm.
- `src/components/corporation/DefenceContractsTab.test.tsx`: covers arm filtering and the arm statistics table.

## Why

The board mostly posted full-tranche orders, which only a large plant could fund and finish, so a small supplier had a tab full of work it could never sign. Small equipment programmes and a small-order share put contracts in the hundreds of thousands to low millions on the board, and the arm tabs and statistics make the book legible once it holds work across all six arms.
