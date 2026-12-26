---
date: 2026-12-26
title: Party manifestos in Germany and Japan plus broken-pledge election penalty
summary: Enrolls Germany (Bundestag) and Japan (Shugiin) in national party manifestos using the shared six-pledge catalog, and adds a bounded next-election vote multiplier penalty for broken prior-term manifesto pledges.
tags: [elections, manifestos, pledges]
badges: [minor]
areas: [backend, fullstack]
---

## What changed

- Enrolled **Germany** (`bundestag`, `snap_bundestag`) and **Japan** (`shugiin`, `snap_shugiin`) in national party manifestos and added their six shared primary-law pledges to `NATIONAL_PLEDGE_CATALOG` alongside the US and Canada (S#311, S#161).
- Added `brokenPledgeElectionMultiplier` (bounded up to -8% across broken prior-term pledges) and optional `priorDeliveryByParty` application in `resolveElectionManifestoMultipliers`.
