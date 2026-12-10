---
date: 2026-12-10
title: Speed up construction loan servicing
summary: >-
  Banks can publish construction loan repayments in batches during the turn.
tags: [banking, performance]
badges: [patch]
areas: [backend, engine]
---

## What changed

- Publish independent construction loan updates together under their servicing receipt.
- Reuse the loan snapshot when checking each update's settlement guard.
