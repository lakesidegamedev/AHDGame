---
date: 2026-12-08
title: Project Mongo reads on top multi-hit API routes
summary: Add explicit field projections to ten high-traffic API routes to reduce database payload size and decode overhead.
tags: [api, performance, mongodb]
badges: [patch]
areas: [backend]
---

Added explicit MongoDB field projections across ten API routes and removed all 25 entries from the API read projection debt baseline.
