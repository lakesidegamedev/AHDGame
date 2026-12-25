---
date: 2026-12-24
title: Portfolio change figures ignore a negative previous balance
summary: Portfolio cards no longer show a misleading percentage change when the previous figure was below zero, such as a company that swung from negative cash to positive.
tags: [portfolio, ui]
badges: [patch]
areas: [frontend]
---

## What changed

The personal and company portfolio sidebars compared the two most recent snapshots as a percentage change without checking the sign of the earlier figure. A balance moving from negative to positive therefore produced a negative percentage (for example, cash going from -$148B to +$18B read as -112%), shown in red as though the position had worsened.

The percentage change chip is now omitted when the earlier snapshot balance is zero or negative, leaving the current figure on its own.
