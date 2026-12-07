---
date: 2026-12-07
title: Settle overdue government bonds with partially funded claims
summary: A bond-market pool can roll over the unfunded part of its holding even after earlier refinancing has set aside some cash.
tags: [bonds, treasury]
badges: [patch]
areas: [engine]
---

## What changed

- Preserve cash already set aside for a maturing government bond and apply the existing par rollover to whole unfunded pool units.
- Use the remaining cash claim for holder payouts and Treasury accounting.
