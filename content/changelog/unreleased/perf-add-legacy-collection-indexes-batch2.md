---
date: 2026-12-08
title: Restore more legacy collection indexes during bootstrap
summary: New and reset worlds restore query indexes for deals, advertising, alignment, banking recovery, battles, cabinets and political records.
tags: [database, indexes, bootstrap]
badges: [patch]
areas: [backend]
---

## What changed

- Reviewed application reads and writes for 30 more legacy collections.
- Added 39 query-backed bootstrap indexes across 20 collections through the existing performance index module.
- Preserved the advertising runtime installer's names and corporation/turn uniqueness guard, plus the bank-failure migration's paid-turn index name.
- Documented primary-key or archive-scan policies for 10 collections without a useful secondary query path, following the first batch's policy convention.
- Removed only the 30 reviewed collections from the legacy exemption list, reducing it from 218 to 188.
- Existing worlds receive missing indexes through index reconciliation; bootstrap restores them for new and reset worlds.
