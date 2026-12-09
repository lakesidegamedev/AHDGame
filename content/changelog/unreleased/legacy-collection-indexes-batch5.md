---
date: 2026-12-09
title: Complete bootstrap index coverage for legacy collections
summary: Recreate secondary indexes for 54 collections on world bootstrap and document index policies for the other 32.
tags: [mongodb, performance, world-reset]
badges: [patch]
areas: [backend]
---

World bootstrap restores query indexes for elections, procurement, regional metrics, and other runtime records. It also restores the existing news deduplication and market sentiment expiry indexes.
