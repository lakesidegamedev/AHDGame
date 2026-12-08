---
date: 2026-12-08
title: Speed up producer market setup and fallback planning
summary: Reuse unaffected supply sums, share tariff exclusion sets across bids, and skip unchanged sites during fallback planning passes.
tags: [economy, performance, turn-engine]
badges: [patch]
areas: [engine]
---

Producer market input order setup and tariff gate checks now reuse intermediate calculations across quotes and bids, and fallback planning passes update only changed sites while keeping identical market results.
