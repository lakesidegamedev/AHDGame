---
date: 2026-12-09
title: Shard bootstrap qualification across three parallel CI runners
summary: Run the three long bootstrap and economy-reset integration suites in parallel matrix jobs instead of sequentially on one runner.
tags: [ci, performance]
badges: [patch]
areas: [backend]
---

CI runs presetBootstrap, economyReset, and resetEconomicOpening integration suites across three parallel runners to shorten PR wall-clock time while preserving the single verify gate.
