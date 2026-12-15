---
date: 2026-12-15
title: Share market settlement work across corporation features
summary: Group rebates, supply reports and construction deliveries now read settled trades together during a turn.
tags: [corporations, economy]
badges: [patch]
areas: [backend]
---

## What changed

The turn worker reconstructs supplier deliveries once for these calculations.
It prepares route restrictions only for orders that received goods.
