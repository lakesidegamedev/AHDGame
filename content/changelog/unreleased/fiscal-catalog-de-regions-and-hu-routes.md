---
date: 2026-12-15
title: Consolidate fiscal seeds, German regions, and Hungarian proposal handling
summary: Share common data and request handling across fiscal seeds, German regions, and Hungarian election reform.
tags: [budgets, regions, elections, refactor]
badges: [patch]
areas: [backend]
---

## Developer notes

- Use the canonical legislation catalog for fiscal seeding and verify the budget and enacted law documents for all eight presets.
- Share the German region rows used by the 2019 and 2023 presets.
- Share request handling for both Hungarian electoral reform proposal routes, including eligibility checks and rate limits.
