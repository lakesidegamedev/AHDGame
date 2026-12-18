---
date: 2026-12-17
title: Redesigned Political Groups UI and fixed PAC actions
summary: Rebuilt the Political Groups directory and detail pages with tabbed dense layouts and local currency formatting, and fixed broken group founding, bill lobbying, campaign ad targeting, corporate targets, and leadership voting.
tags: [politics, pacs, ui]
badges: [minor]
areas: [fullstack]
---

The Political Groups directory (`/pacs`) and group detail pages (`/pacs/[id]`) now use a compact tabbed layout with local currency formatting, inline leave confirmation showing forfeited contributions and voting power, live payout and scrutiny previews, and category filters on the public ledger.

Fixed several broken Political Group actions:

- Founding a new group while already belonging to one now returns a clean error instead of failing after debiting funds and actions.
- Bill lobbying now finds legacy US bills and legislators, filters out closed ballots, and lists pending and active lobby offers directly on the group page.
- Disclosed campaign ad targeting now loads all active eligible races (removing the 40-election cutoff), supports selecting target states for presidential races, auto-quotes audiences with remaining race caps, and handles candidates with null ad revisions or default policies.
- Head leadership votes now require non-zero contributions, re-tally immediately after contributions and departures, keep sponsored party and union heads synced, and exclude ineligible foreign corporations.
- Switching a company's recurring target between fixed dollar and percentage modes now resets the field cleanly to a valid cap-aware value.
