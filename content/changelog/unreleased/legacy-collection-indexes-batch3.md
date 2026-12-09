---
date: 2026-12-09
title: Cover 47 legacy collections in the bootstrap index plan
summary: Restore query indexes for 38 collections at world bootstrap and document nine collections served by their primary keys.
tags: [mongodb, performance, world-reset]
badges: [patch]
areas: [backend]
---

World bootstrap recreates indexes for regional data, government records, markets, treasury, events, and unions. Nine snapshot, history, and singleton collections use their existing primary-key indexes.
