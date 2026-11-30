---
date: 2026-11-30
title: Settle NPC deposits and political ads at usable cash precision
summary: >-
  NPC bank deposits use an increment the bank and household pool can store.
  Political ads can recover when a seller credit is too small to change the balance.
tags: [economy, media, banking]
badges: [patch]
areas: [engine]
---

## What changed

- Quote NPC bank deposit flows on the same cash increment as household lending.
- Recover entirely refused political media payments with a stable quote that excludes seller dust.
