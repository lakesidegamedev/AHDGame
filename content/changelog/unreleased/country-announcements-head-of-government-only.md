---
date: 2026-12-07
title: Country announcements restricted to head of government and moved to Address tab
summary: >-
  Restricted country announcements to the sitting head of government and moved
  the form off the public White House and executive overview pages into the
  Address tab.
tags: [executive, ui]
badges: [patch]
areas: [fullstack]
---

## What changed

- Restricted `GET`/`POST /api/country/[code]/executive/announcements` to the sitting head of government only; cabinet members and vice presidents can no longer send country-wide announcements.
- Removed the Country announcement form from the White House and executive Overview pages and moved it into the leader-only **Address** tab, styled to match the Address tab cards and inputs.
