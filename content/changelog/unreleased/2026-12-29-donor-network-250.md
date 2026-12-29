---
date: 2026-12-29
title: Donor network ladder extended to level 250
summary: The donor network now runs to level 250. Every level up to 75 pays exactly what it did before, and the action and fund cost curves are stretched across the full range so reaching 250 costs 20 actions at the top.
tags: [gameplay, economy, actions]
badges: [minor]
areas: [backend, frontend]
---

## What changed

- Raised the donor network ceiling from 75 to 250 (`MAX_DONOR_BASE_LEVEL`). Every level up to 75 keeps its old income bonus, fundraise yield and build cost; the ladder simply continues to 250 (L250 pays a mega-state bonus of +$200,000/hr before influence, and a full-influence fundraise of $1.1M before the Fundraising stat).
- Recalibrated the Build Donor Network action-point curve across the new 0-250 range: 4 AP at level 0, 7 at 75, 10 at 125, 20 at 250. The average AP per level is unchanged, so the climb to 250 takes about 2,650 AP against 790 for the old 0-75 range.
- The fund cost stays the same linear formula (₳3,000 + ₳1,500 per current level), so level 249 to 250 costs about ₳377,000 at average GDP; the full 0 to 250 climb is about ₳47.4M.
- The profile and character pages now show the fixed ceiling of 250 instead of treating the top-ranked player's level as the maximum, and the stats wiki page and donor costs chart show the new range.
