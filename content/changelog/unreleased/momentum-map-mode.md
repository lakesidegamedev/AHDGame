---
date: 2026-12-21
title: Momentum map mode for Country Maps and Campaign Manager
summary: Added a Momentum map layer on all mappable country maps and Campaign Manager showing vertical up and down Campaign Support bars per candidate relative to neutral 50.
tags: [elections, campaigns, maps]
badges: [minor]
areas: [fullstack]
---

## What changed

- Added a Momentum layer to US, parliamentary, and multi-region country maps with race type, election stage, and primary party selectors, national race fallback display, hover breakdown, and legend.
- Added a Standings / Momentum mode toggle to Campaign Manager using shared President Infinity-style vertical bars above and below neutral 50 Campaign Support.
- Added `?mode=momentum` to `/api/map/overview` and included signed candidate `momentum` on `view=campaign` election responses while keeping raw `support` fog-of-war intact for `PersuasionDrivers`.
