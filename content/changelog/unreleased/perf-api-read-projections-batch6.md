---
date: 2026-12-08
title: Narrow MongoDB reads across twenty-five country API routes
summary: Add explicit field projections to 25 country API routes and remove their unprojected read baseline entries.
tags: [api, performance, mongodb]
badges: [patch]
areas: [backend]
---

Added explicit MongoDB field projections to 25 country API routes covering nationalization previews, party management, referendums, and regional data. Reads retain the fields needed by permission checks, shared helpers, and responses while avoiding unrelated document data.
