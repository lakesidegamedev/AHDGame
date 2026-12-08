---
date: 2026-12-08
title: Project Mongo reads on twelve additional API routes
summary: Add explicit field projections to twelve high-hit API routes and remove 22 entries from the API read projection baseline.
tags: [api, performance, mongodb]
badges: [patch]
areas: [backend]
---

Added explicit MongoDB field projections across twelve country, region, Discord bot, cabinet, wiki, and action API routes, removing 22 unprojected reads from the legacy baseline.
