---
date: 2026-12-09
title: Raise per-order sector build unit cap and sync dialog facility limit
summary: >-
  Raised the per-order sector capacity build cap from 10M to 250M units and
  synced the sector expansion dialog's facility limit with the server unit cap
  so large Energy and Extraction orders no longer fail with a raw units error.
tags: [corporations, ui]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- Raised `MAX_BUILD_UNITS_PER_ORDER` from `10,000,000` to `250,000,000` capacity units so high-quantum sectors (such as Energy and Extraction at 250 units per facility) can submit large single orders like 50,000 power stations without hitting the sanity cap.
- Synced the sector expansion dialog's maximum facility count with `Math.floor(MAX_BUILD_UNITS_PER_ORDER / unitsPerFacility)` so the UI validates per-order limits in facilities instead of allowing submissions that fail server Zod validation.
