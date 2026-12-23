---
date: 2026-12-23
title: Paid-off bonds leave the Outstanding bonds list
summary: Matured and retired bond issues are filtered out of the Outstanding bonds table and its issue count, so the list only shows bonds that still owe money and matured issues no longer pile up there.
tags: [corporations, bonds]
badges: [patch]
areas: [frontend]
---

## What changed

- The Outstanding bonds section on the company Bonds tab now lists only live issues and counts only those, instead of showing every bond ever issued.
- When every issue has been paid off, the section says how many matured issues were settled and points to Bond history.
- Defaulted issues that have not matured still appear in the table.
