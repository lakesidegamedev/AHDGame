---
date: 2026-12-15
title: Faster loading across key game pages
summary: >-
  The home page can load while Discord counts refresh. Government contract charts load when
  shown, and the politicians directory opens with a shorter list that can be expanded.
tags: [performance, government contracts, elections, notifications]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- Load the contractor share and award trend charts only when their views display them.
- Use the last successful Discord counts on the home page and refresh them in the background.
- Show the first 50 matching politicians and let players reveal more. Switching countries cancels the previous roster request.
- Keep election results and page alert polling to one request at a time.
