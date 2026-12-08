---
date: 2026-12-08
title: Replace double casts with typed domain data
summary: Strengthen census, ownership proof and legislation estimate types while preserving existing behavior.
tags: [refactor, typescript]
badges: [patch]
areas: [backend]
---

## What changed

- Remove 81 double casts from country census models, seed calibration, the position editor preset API, source ownership proof and fence handling, and legislation estimates.
- Share a typed census adapter that preserves numeric values and record references.
- Lower the double cast baseline for the cleaned files.
