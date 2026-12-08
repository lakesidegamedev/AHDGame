---
date: 2026-12-08
title: Smaller database reads for nominations and corporation actions
summary: Fifteen API routes load only the document fields their responses and validation need.
tags: [performance, mongodb, api]
badges: [patch]
areas: [backend]
---

## What changed

- Added explicit MongoDB projections to 15 reads across congressional nominations, corporation actions, buyer search, and central bank nominations.
- Preserved fields used by authorization, ownership checks, currency balances, transfer barriers, and defence eligibility helpers.
- Reduced the API unprojected read baseline from 168 to 153.
