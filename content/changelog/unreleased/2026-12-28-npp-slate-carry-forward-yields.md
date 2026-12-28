---
date: 2026-12-28
title: Automatic slate carry-forward no longer pulls NPCs out of a race they already contest
summary: When a new race opens and the party's previous slate board is carried into it automatically, NPCs already standing in another open primary stay on that ballot instead of being moved into the new race.
tags: [elections, npp, slate]
badges: [patch]
areas: [backend]
---

## What changed

- The NPP slate filing pass now distinguishes a chair's own slate instruction from a carried-forward automatic row. An automatic row is released with an "In Another Race" refusal instead of withdrawing an existing active candidacy, so an NPC the chair filed in an open race is not moved when a snap election opens.
- A chair-issued assignment still moves an NPC into the assigned race as before.
