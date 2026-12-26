---
date: 2026-12-26
title: Expanded constitutional systems and monarchy abolition
summary: Adds semi-presidential, semi-constitutional monarchy, and absolute monarchy targets, tracks monarchyAbolished and headOfStateMode on countryState, and enforces a three-fourths supermajority for adopting an absolute monarchy.
tags: [constitution, monarchy, legislation]
badges: [minor]
areas: [backend, engine]
---

## What changed

- Expanded `GovernmentType` and `ConstitutionalReformTarget` with `semiPresidential`, `semiConstitutionalMonarchy`, and `absoluteMonarchy` across core system tables, legislation schemas, and constitutional reform enactment.
- Tracked `monarchyAbolished` and `headOfStateMode` on `countryState` so abolishing a monarchy (including Japan, UK, Canada, Spain, and Sweden) transitions head-of-state mode cleanly to republican and restoring a monarchy clears it.
- Enforced a three-fourths supermajority threshold in chamber votes for adopting an `absoluteMonarchy` alongside the standard two-thirds constitutional reform threshold.
