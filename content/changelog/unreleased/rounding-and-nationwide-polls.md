---
date: 2026-12-30
title: Nationwide polls, savings closure and state advances
summary: >-
  Polls now work in combined regions that have census data, characters with a
  tiny leftover savings balance can be deleted, and state companies receive their
  advance when the treasury is nearly empty.
badges: [patch]
areas: [backend]
---

## What changed

- Polls in nationwide and other combined regions now count the same member regions that elections count.
- Closing savings no longer fails when the account holds less than half a cent.
- A state operating advance no longer asks for slightly more than the treasury holds.
- Setting a state party tax rate updates the existing chapter when it is stored under an older key.
