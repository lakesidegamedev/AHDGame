---
date: 2026-12-10
title: Reduce producer market scheduling work
summary: >-
  The producer market checks each group of orders for shared spending and supply
  constraints before calculating whether it can run in parallel.
tags: [economy, performance]
badges: [patch]
areas: [engine]
---

## What changed

- Reuse the buyer and limit lists when scheduling groups of producer orders.
- Calculate spending bounds only for groups still eligible to run in parallel.
