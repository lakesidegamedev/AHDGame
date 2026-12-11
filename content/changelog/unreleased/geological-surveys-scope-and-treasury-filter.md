---
date: 2026-12-10
title: Keep extraction sector surveys state-local and default Treasury surveys to federal crews
summary: >-
  Extraction sector pages now show only geological surveys in that sector's state, and the Treasury geological surveys panel defaults to federal surveys with a toggle to view all surveys nationwide.
tags: [extraction, ui]
badges: [patch]
areas: [frontend]
---

## What changed

- Remove the cross-state geological survey list from extraction sector resource panels so each sector only displays surveys for its own state.
- Add a Federal / All filter toggle (defaulting to Federal) on the Treasury geological surveys panel, with active counts per scope and a one-click shortcut to inspect all corporate and regional surveys nationwide.
