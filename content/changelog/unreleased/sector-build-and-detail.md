---
date: 2026-12-17
title: Speed up sector market suggestions and sector detail loads
summary: >-
  Building a sector and loading sector pages is faster across desktop and
  mobile. Market suggestions, demand sizing, and sector detail pages now share
  per-turn reference caches and indexed demand lookups instead of rescanning the
  world on every filter change or navigation.
tags: [corporations, performance]
badges: [patch]
areas: [fullstack]
---

## What changed

- Added turn-scoped and short-TTL write-invalidated caching for world sector snapshots, funded build demand, producer snapshots, national market shares, legacy tech context, and reachable trade books.
- Indexed funded build books and demand producers so sector sizing runs in constant time per lookup rather than scanning all regions and producers for every state.
- Updated `GET /api/corporations/[id]/expand-suggestions` and `GET /api/corporations/[id]/sectors/[sectorId]` to reuse turn reference data and parallelize independent queries.
- Added client-side caching in the market expansion picker across filter and sector-type switches, removed redundant router refreshes after navigation, and removed mobile backdrop blur from its sticky action footer.
