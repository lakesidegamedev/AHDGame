---
date: 2026-12-05
title: Defence board postings last longer and deliveries are not due in hours
summary: >-
  A posting now stands for twelve turns instead of eight, and a signed order gets a day of
  slack on top of its build time instead of six hours. The board's descriptions were
  rewritten in plain language.
tags: [military]
badges: [patch]
areas: [engine]
---

## What changed

- `BOARD_OFFER_LIFETIME_TURNS` is 12, so a posting is not withdrawn before a player has had a chance to see it.
- `BOARD_DEADLINE_SLACK_TURNS` is 24, so a delivery deadline is the build time plus a day rather than the build time plus six hours.
- Programme notes on the board now name the formation or the kit that is bought, and the board's explanatory copy no longer quotes the tender price it does not pay.
