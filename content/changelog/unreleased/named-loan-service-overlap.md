---
date: 2026-12-07
title: Prevent extra instalments when a named loan is paid off
summary: >-
  If you try to repay a named loan while the game is processing a turn,
  the game asks you to retry. This prevents a scheduled instalment from
  charging against an outdated loan balance.
tags: [banking]
badges: [patch]
areas: [backend]
---

## What changed

- Use the existing turn guard for voluntary named-loan repayments and commit each repayment as one transaction.
