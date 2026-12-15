---
date: 2026-12-15
title: Canada's Campaign Manager map loads faster
summary: >-
  The national map opens with a smaller download. Select a province or territory
  to load its detailed coastline, federal ridings and census divisions.
tags: [Canada, Campaign Manager, maps]
badges: [patch]
areas: [frontend]
---

## What changed

- The campaign map loads detailed boundaries for the selected province or territory and reuses them when switching race types.
- If local boundaries fail to load, the map offers a retry and keeps the selected province or territory in view.
