---
date: 2026-12-15
title: NPP impeachment votes follow the target's current party
summary: >-
  When an impeachment target changes party while a chamber vote is open, NPP
  blocs now re-grade their ballots against the target's current party and
  stance. Ballots held by a standing party whip keep the whip's direction.
tags: [congress, impeachment, npp]
badges: [minor]
areas: [backend]
---

## Developer notes

- `autoVoteNppsForImpeachmentStage` re-grades previously cast NPP ballots
  instead of skipping every existing vote, rewriting the stored ballot and
  moving the seat-weighted tally counters atomically.
- A bloc voting the direction of a standing party whip for the current stage
  and chamber keeps its ballot, so whip-backed votes survive a re-grade.
- Coin flips are seeded per case, stage, bloc and target party when no rng is
  injected, so each turn re-grades to the same verdict.
