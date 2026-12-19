---
date: 2026-12-19
title: Independence desire moves again
summary: Independence and reunification desire now advance each turn from the region's stored value instead of a fixed default.
tags: [politics, referendums]
badges: [patch]
areas: [backend, engine]
---

The turn update reads each region's stored independence desire, so the Sovereignty tab's drift and the value it moves actually agree. Texas, California, New England and the UK regions were stuck at an older reading because the query missed the stored field.
