---
date: 2026-12-10
title: Election totals stay consistent when votes are rounded
summary: German second votes and projected US electoral votes preserve the available total. Election-night candidate counts add up to the reported count.
tags: [elections, results]
badges: [patch]
areas: [engine]
---

## Developer notes

- Apportion whole votes from the shared total at each reporting or allocation boundary.
- Keep normalized forecast probabilities at calculation precision.
