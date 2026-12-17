---
date: 2026-12-17
title: Fix operating reserve upkeep in small markets
summary: Small-market discounts now also reduce the upkeep eligible for operating reserves, so a discounted plant bill can clear without stopping the turn.
tags: [corporations, economy]
badges: [patch]
areas: [engine]
---

## Developer notes

- Keep idle upkeep and the total bill unchanged; only the classification of discounted upkeep changes. Disaster charges remain ineligible for operating reserves.
