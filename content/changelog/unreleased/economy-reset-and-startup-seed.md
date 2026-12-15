---
date: 2026-12-15
title: Reliable economy resets and startup seed checks
summary: Economy resets finish and release their lock together. Hosted startup checks the preset's core data before running any seed repair.
tags: [economy reset, startup, seeding]
badges: [patch]
areas: [backend]
---

World resets and economy resets reserve the world exclusively. A completed economy reset releases its lock and leaves turns paused for operator review. Hosted startup skips repair when the preset's core data is complete and reports failures when required seed data cannot be restored.
