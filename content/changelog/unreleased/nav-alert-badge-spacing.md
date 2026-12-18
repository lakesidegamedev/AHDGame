---
date: 2026-12-11
title: Navbar alert counts sit clear of their labels
summary: The red count chips next to the nav tabs have breathing room and read at a glance.
tags: [nav, ui]
badges: [patch]
areas: [frontend]
---

## Developer notes

- `WorldNavBadge` now takes a `placement` (`row` | `tab`). Row placements keep `ml-auto` for right-aligned menus; the navbar tab passes `tab`, which uses `ml-1.5` instead. `ml-auto` never did anything inside the tab's `inline-flex` row, so the chip butted straight into the label.
- The chip is a fixed 18px circle with `min-w-[18px]`, so single digits and `9+` share one shape and match the inbox bell chip already in the bar.
