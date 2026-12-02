---
date: 2026-12-01
title: Carry household demand across whole-unit price steps
summary: >-
  Fractions carry forward as the offered price falls, so household orders can
  reach the next whole unit within their existing budget.
tags: [economy, markets]
badges: [patch]
areas: [engine]
---

## What changed

- Round the total affordable quantity at each price step.
- Keep submitted quantities whole and preserve the original spending limit.
