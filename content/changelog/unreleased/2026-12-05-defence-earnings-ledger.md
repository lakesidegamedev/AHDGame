---
date: 2026-12-05
title: Defence contracts now show what they earned, and building materiel takes longer
summary: >-
  Each defence contract card shows how much it has earned so far, and the contracts tab
  gained an earnings ledger that compares earned, paid, build cost and net margin per
  contract. Defence sector construction now takes 96 turns instead of 72, so producing
  materiel is no longer a quick click. Defence procurement contracts remain enabled and
  active.
tags: [military, balance]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- Each order card on the defence contracts tab now shows an "Earned" figure: lots
  delivered times the struck price, alongside the existing per-lot, margin and paid
  figures.
- A new "Earnings ledger" table lists every contract with its status, delivered versus
  ordered lots, earned, paid, build cost and net margin, so a CEO can see at a glance
  which contracts made money and which did not. An empty state is shown when there are
  no contracts yet.
- Defence sector construction time increased from 72 to 96 turns, matching heavy and
  sited industry. A defence plant now takes four in-game days to build instead of three.
- Defence procurement contracts remain enabled and active. Existing signed contracts
  continue to deliver, and new contracts can still be awarded and accepted.
