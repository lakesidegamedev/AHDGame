---
date: 2026-12-15
title: Sector purchase retries with a fresh quote
summary: >-
  When a sector purchase is refused because the total changed, the buy panel now
  reloads the current quote so the player sees the updated total and can confirm
  again without reloading the page.
tags: [corporations, fix]
badges: [patch]
areas: [frontend]
---

## What changed

- A refused sector purchase that reports a changed total, changed sites or a changed strategy conversion now reloads the sector quote and updates the displayed purchase breakdown.
- The confirmation button then sends the refreshed total on the next attempt instead of repeating the stale one.
