---
date: 2026-12-26
title: War overhaul with bidirectional fronts, resistance, tactics, and wargames
summary: Adds signed -100 to +100 interstate occupation tracking, active partisan resistance and occupier postures, multi-sector theater fronts, commander tactics and recon, and Defense Minister peacetime wargames.
tags: [military, war, defense]
badges: [minor]
areas: [fullstack, engine]
---

## What changed

- **Bidirectional occupation and active partisan resistance**: new interstate wars track signed control from -100% (counter-invasion into Side B) through 0% (border) to +100% (Side A occupied), with active resistance levels, occupier postures (Civil Administration, Garrison Control, Counterinsurgency Sweep), and 12-turn resistance funding tiers.
- **Multi-sector theater fronts and general orders**: conflicts support up to 5 regional fronts whose weighted controls roll up to conflict-wide control, front general orders (Spearhead Attack, Hold / Fortify, Pin / Flank, Rear Garrison), and temporary bomber/naval strategic missions.
- **Between-offensive commander tactics**: commanders can pick offensive and defensive doctrines (Armored Breakthrough, Defense in Depth, Attrition Barrage, Air-Land Blitz, Elastic Withdrawal) with bounded counter multipliers and recon levels that narrow forecast uncertainty.
- **Defense Minister peacetime wargames**: dry-run joint exercises powered by the live PvP battle math against five opposition templates, plus an optional 24-turn cooldown exercise commit granting a small readiness and general XP pulse.
