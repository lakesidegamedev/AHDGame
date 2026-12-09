---
date: 2026-12-08
title: Leaner country API database reads
summary: Country executive, legislature, and national corporation APIs load only the document fields they use.
tags: [performance, api, mongodb]
badges: [patch]
areas: [backend]
---

## What changed

- Added explicit field projections to 25 country API reads covering coalitions, congress, corporation search, manifestos, executive offices, legislature leadership and members, map overview, and national corporations.
- Preserved fields used by authorization, ownership and CEO checks, treasury draw allowances and currency selection, notifications, and response payloads.
- Removed these 25 routes from the unprojected API read baseline.
