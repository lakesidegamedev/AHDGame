---
date: 2026-12-10
title: Fix geological survey visibility and show live progress on extraction sector pages
summary: >-
  Fixes sequential corporation ID handling in GET /api/prospecting so active
  geological surveys actually appear on extraction sector pages, displays both
  local state surveys (corporate and government) and the player's surveys in
  other states (CEO, Treasury Secretary, or Governor), and adds turn progress
  bars and sponsor labels.
tags: [corporations, extraction, ui]
badges: [patch]
areas: [backend, frontend]
---

- Fixed `GET /api/prospecting` rejecting numeric sequential `corporationId`
  values (such as `/corporation/42/sector/...`) with HTTP 400, which caused
  `ResourceCapacityPanel` to silently display "No geological surveys yet." even
  when surveys were active.
- Passed the resolved corporation ObjectId from the sector detail page and
  widened `ResourceCapacityPanel` to load all surveys in the current state
  (corporate, federal, and state government) plus the signed-in player's own
  surveys in other states via `includeMine=1` (with `Cache-Control: private,
no-store` and no `initiatorUserId` exposure).
- Upgraded `ProspectingSurveyList` with progress bars, turn progress
  (`Turn X of Y`, turns remaining, completion turn), sponsor badges (company
  name, Federal government, State government, and viewer ownership tags), and
  clickable region badges on cross-state and Treasury cabinet lists, fully
  localized in English and German.
