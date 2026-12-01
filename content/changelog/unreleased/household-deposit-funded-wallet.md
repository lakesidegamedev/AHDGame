---
date: 2026-12-01
title: Base household deposits on funded wallet balances
summary: >-
  Household deposits now use the money in the wallet after the turn's funding
  has settled.
tags: [economy, banking]
badges: [patch]
areas: [engine]
---

## What changed

- Cap each household deposit to settled wallet cash before claiming the transfer.
- Keep the wallet debit and bank credit balanced at a cash increment both can store.
