---
date: 2026-12-09
title: Summarize server startup and check local readiness
summary: Node startup logs a structured summary, and npm run doctor checks local setup without exposing secrets.
tags: [observability, developer tooling]
badges: [patch]
areas: [backend]
---

Run `npm run doctor` to check Node, Cargo, local environment variables, and MongoDB connectivity. Pass `-- --skip-db` to skip the ping. Set `AHD_DEBUG_BOOT_HEAP=1` to log memory snapshots during server startup.
