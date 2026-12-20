---
date: 2026-12-20
title: Cabinet action recharge copy and Cabinet wiki page
summary: Cabinet v2 offices and the Cabinet wiki page now say charges recharge one every 24 turns, up to 4, instead of refilling at midnight Eastern Time.
tags: [cabinet, ui, wiki]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- The office emergency panel, estates roster and estate API errors pick the v2 recharge hint from the country's cabinet system version. Legacy daily-reset cabinets keep the midnight hint.
- The Cabinet wiki page table row, worked example and action-charge chart now follow the 24-turn recharge; an idempotent startup migration updates the authored page in live worlds.
