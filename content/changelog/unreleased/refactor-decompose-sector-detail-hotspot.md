---
date: 2026-12-08
title: "Split the corporation sector detail query"
summary: >-
  Separate sector operations, identity, market actions, and response assembly.
  Sector pricing, capacity, and commodity balances can be tested without MongoDB.
tags: [corporations, refactor]
badges: [patch]
areas: [backend]
---

## Technical details

- The sector detail query coordinates the existing reads and assembles the same response for the corporation page and support ticket view.
- Direct rule tests cover receipt pricing, capacity and throughput limits, legacy commodity balances, and the upkeep and wage breakdown.
