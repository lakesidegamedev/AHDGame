---
date: 2026-12-21
title: Redesign NPP profile pages and voting record
summary: >-
  Non-player politician profiles now follow the character profile layout and
  theme tokens, replace internal simulation numbers and shorthand in legislative
  vote breakdowns with plain-English explanations, and separate past votes from
  current bill leans with relative turn timing.
tags: [ui, npp, politics]
badges: [patch]
areas: [frontend]
---

## What changed

- Updated `/politicians/npp/[id]` (`src/app/politicians/npp/[id]/page.tsx`) to match the `/character/[id]` header band, 2-column grid, semantic CSS color tokens, and tabbed `Actions` / `Deals` aside (`NppInteractCard`), while deduplicating public financial disclosures into a single `Finances` section.
- Replaced unrounded cross-pressure floats and internal shorthand in `CrossPressureForceBar`, `NppForecastCard`, and `src/lib/npp/crossPressureDisplay.ts` with rounded values, plain-English pull descriptions, relative turn timing, and collapsed factor details on older closed votes (`NppVoteRecordList`).
- Added `subjectLabel` support to `PoliticalCompass` and `PolicyDemographicsCard` so NPP profiles label the compass marker with the politician's name, added `"profile"` to the `/politicians` i18n client catalog rule and `"/politicians/npp"` to `ShareGamePage`, and aligned NPP badges in state and country politician lists (`NPPsList`, `PoliticiansClient`).
