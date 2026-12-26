---
date: 2026-12-26
title: Party-switching favorability, infamy, and influence backlash
summary: Adds bounded favorability, infamy, and political-influence penalties when switching between two political parties, scaled by ideological distance and officeholder status.
tags: [parties, politics, favorability]
badges: [minor]
areas: [backend]
---

## What changed

- Added `computePartySwitchBacklash` in `src/lib/parties/rules/partySwitchBacklash.ts` and applied it in `applyCharacterPartyJoin` when moving between two distinct non-independent parties (S#304).
- Penalties scale with the ideological distance between the old and new parties and add an extra cost for seated officeholders crossing the aisle.
- Joining from Independent, spending a post-reset free party move, or staff-override moves remain exempt.
