---
date: 2026-12-18
title: Merging into a company's ticker completes without a duplicate-key stall
summary: A merger whose surviving company takes the absorbed company's ticker symbol now settles on the first turn instead of failing the turn and retrying.
tags: [corporations, mergers, reliability]
badges: [patch]
areas: [backend]
---

## What changed

When a subsidiary merger renames the surviving company to the absorbed company's ticker symbol, settlement now releases that ticker from the absorbed corporation before updating the survivor, so the unique ticker index does not stall the turn.
