---
date: 2026-12-15
title: Secured sector purchases quote the total the purchase checks
summary: >-
  Buying a listed sector that carries a funded construction loan now shows the
  same total the purchase expects, so the buy no longer repeats a changed-total
  refusal on every attempt.
tags: [corporations, fix]
badges: [patch]
areas: [frontend]
---

## What changed

- The for-sale quote on a sector page takes the secured-sale branch from the site's construction loan rather than from the listing's pledged flag, which not every listing path wrote.
- A secured listing's quoted total keeps the unrounded base price, matching the figure the purchase checks.
- The buyer's secured-loan note and merge notice now follow the same loan-based branch.
