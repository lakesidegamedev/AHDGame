---
date: 2026-12-24
title: Unfunded buyer orders no longer trip supply walls or route warnings
summary: >-
  Demand-scale fill checks now measure funded orders so a cash-short buyer does not
  falsely freeze national demand growth, and unsold-output diagnostics now attribute
  cash-exhausted buyers to buyer budget limits instead of unreachable routes.
tags: [economy, corporations]
badges: [patch]
areas: [engine]
---

## What changed

- National demand-scale fill and shortage checks now measure funded first-choice demand rather than unfunded requests, so a single cash-short corporation cannot trip a physical supply wall during a commodity surplus.
- Unsold-output and input-shortage diagnostics now measure each buyer's remaining clearing budget (excluding same-turn sales revenue that cannot fund clearing purchases), reporting cash-exhausted buyers under buyer budget limits instead of unreachable freight or trade routes.
