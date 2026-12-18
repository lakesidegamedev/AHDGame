---
date: 2026-12-18
title: Better profile links, party chair header, rounded totals and visible sorted columns
summary: >-
  Party election candidates and the party header now link names to profiles
  with pictures and borders, batch action totals are rounded cleanly, and
  sortable tables keep the active sorted column visible on small screens.
tags: [parties, elections, ui, actions, market]
badges: [patch]
areas: [fullstack]
---

## What changed

- Party committee and national leadership election candidate cards show the
  candidate's profile picture or standard avatar fallback inside their profile
  border, and both the portrait and name open their character profile.
- Party headquarters headers show the national chair's profile picture, name
  and profile link.
- Committee seat portraits on the party page include the member's profile
  border.
- Batched action results round political influence, favorability and infamy
  totals to the displayed precision instead of printing raw floating-point
  tails.
- Stock, bond, fund, wealth, corporation sector and CEO operations tables
  always show the column they are currently sorted by, even on narrow screens.
