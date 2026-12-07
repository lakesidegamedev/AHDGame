---
date: 2026-12-07
title: Bulk market price uses one menu
summary: >-
  The CEO operations table sets the market price across sectors from a single menu instead
  of a row of percentage buttons.
tags: [corporation, ceo, pricing, frontend]
badges: [patch]
areas: [frontend]
---

## What changed

- `src/components/corporation/ceo/CeoOperationsTable.tsx`: the bulk bar's market-price control is one menu with Auto and the existing posture steps, applied by a single Set price button. The direct posture buttons are gone, so the bar no longer grows by one button per step.
- `src/components/corporation/ceo/CeoOperationsTable.test.tsx`: asserts the menu carries every step, that no percentage buttons remain, and that applying sends the posture directly with no preview or confirm.

## Why

The bulk bar already carries scope, output, growth, capacity and wage controls. A menu keeps the market-price lever the same width as the others while preserving every posture step.

Affects: corporations using the CEO operations table to set market price across sectors. UI-only change to an existing bulk lever; no new pricing rule, formula or schema change.
