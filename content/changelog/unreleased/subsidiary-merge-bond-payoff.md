---
date: 2026-12-10
title: Pay off subsidiary bonds directly inside the Merge Companies modal
summary: >-
  Adds an inline bond payoff workflow inside the subsidiary Merge Companies
  modal with parent or subsidiary-first funding options, distinguishes bond,
  IMF, and negative cash merge blockers, and fixes institutional, public float,
  and self-held accounting in parent bond payoffs.
tags: [corporations, bonds, ui]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- Added an inline pre-merge bond payoff panel inside the Merge Companies modal showing the absorbed subsidiary's outstanding bond count, net external payoff, and funding breakdown (parent cash or subsidiary cash first) with two-step confirmation that refreshes the modal and unlocks the merger in place.
- Separated pre-merge financial blockers on both the modal and `startGroupMerge` into distinct messages for outstanding bonds, IMF facilities, and negative cash.
- Updated `POST /api/corporations/[id]/parent-bond-payoff` to support `subsidiary_first` funding, exclude self-held issuer units from the cash debit, pay index fund and NPP bondholders, credit the bond market pool for public float units, include reserved corporate shareholdings in ownership checks, and reject payoffs while a turn is processing.
