---
date: 2026-12-11
title: Construction orders work with browser translation
summary: Building new facilities no longer crashes the page when the browser has translated the build button.
tags: [corporations, construction, accessibility]
badges: [patch]
areas: [frontend]
---

## What changed

- Loading buttons keep a stable label element so browser translation can change the text safely.
