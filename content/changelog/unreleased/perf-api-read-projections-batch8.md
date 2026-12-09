---
date: 2026-12-09
title: Narrow database reads across 36 API routes
summary: Select only the fields needed by API responses and actions, reducing the data loaded from MongoDB.
tags: [api, performance, mongodb]
badges: [patch]
areas: [backend]
---

Added explicit MongoDB field projections to 36 API routes, including leaderboard, upload, moderator, and cabinet routes.
