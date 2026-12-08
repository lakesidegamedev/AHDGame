---
date: 2026-12-08
title: "Route more database access through typed collection helpers"
summary: "Replace 80 tracked data-access hits with typed collection helpers while preserving gameplay behavior."
tags: [refactor, database, data-access]
badges: [patch]
areas: [backend]
---

## What changed

- Route admin and congressional leadership elections, currency conversion, regional bill resolution, party secession, Russian succession, and acquisition settlement fixtures through typed collection helpers.
- Select regional fanout collections through a finite registry of existing typed helpers, including the energy plant helper.
- Preserve query filters, projections, sessions, and writes, with focused mock database and gameplay regression coverage.
- Lower the data access baseline from 479 to 399 hits only for the eight converted modules.
