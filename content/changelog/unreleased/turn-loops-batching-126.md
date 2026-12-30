---
date: 2026-12-29
title: Batched per-row MongoDB loops across turn, merge, election, and referendum paths
summary: One hundred and one per-row database loop operations were replaced with batched `$in` reads, `insertMany`, `updateMany`, and `bulkWrite` calls, or cleanly unrolled where iterating a fixed pair of collections.
tags: [performance]
badges: [patch]
areas: [backend]
---

Several turn-reachable paths still issued one database read or write per row inside loops, adding unnecessary round-trips on large worlds.

- Batched per-row reads and writes across `mortality`, `mergeRegion`, `mergeCountry`, `evacuateRegionPolitics`, `alignmentPhase`, `generalResolution`, `processExpiredBannedShareholders`, `playerHandoff`, `nppPolicy`, `processReferendumLifecycle`, `cabinetTransition`, `leadershipElections`, `billProposalLimits`, `subsidyBudgetTurn`, `applyConflictOutcomeAlignment`, `crisisTurn`, `actuate`, `stateBillVoting`, `suspiciousDetection`, `archiveWithdrawnCampaigns`, `forexTurn`, `treatyEntryNotice`, and `applyEffects`.
- Replaced fixed two-iteration `[false, true]` collection loops with direct helper calls in `roParliamentTransition` and the five Russian seating modules so both collections are handled cleanly without looped dispatch.
- Lowered the `turnMongoLoops` ratchet baseline from 327 to 226 (-101 operations). In `mergeRegion.ts`, the per-index probe now reads source and target rows together with `$in` so the per-row collision `findOne` is eliminated.
