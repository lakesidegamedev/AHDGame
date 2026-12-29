---
date: 2026-12-29
badges: [patch]
tags: [maintenance]
areas: [backend]
---

Migrated 149 server-side `console` calls across 128 backend and simulation modules to the shared structured logger. Logs now carry consistent component tags and automatic redaction of sensitive values, while non-fatal best-effort warnings stay at warning level instead of creating unnecessary error alerts.
