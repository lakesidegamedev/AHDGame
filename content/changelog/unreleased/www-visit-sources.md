---
date: 2026-12-31
title: Visit sources are counted again
summary: >-
  Opening the game through its www address no longer hides which site a visitor
  came from.
tags: [ui]
badges: [patch]
areas: [backend]
---

## What changed

- Links to the www address forward to the main address without dropping which
  site the visitor came from. Only the site name is shared, never the full page.
