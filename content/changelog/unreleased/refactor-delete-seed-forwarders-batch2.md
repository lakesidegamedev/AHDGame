---
date: 2026-12-09
title: Remove redundant seed re-exports
summary: Import country seed data and wiki seed helpers directly from their source modules.
tags: [refactor, seeds]
badges: [patch]
areas: [backend]
---

## What changed

- Remove 128 seed forwarding modules and update their callers to use the canonical imports.
