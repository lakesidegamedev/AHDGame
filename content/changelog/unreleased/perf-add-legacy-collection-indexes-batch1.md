---
date: 2026-12-08
title: Restore indexes for large legacy collections during bootstrap
summary: New and reset worlds restore query indexes for trading, supply, labour relations, monetary history and political records.
tags: [database, indexes, bootstrap]
badges: [patch]
areas: [backend]
---

## What changed

- Reviewed the 25 largest legacy collections against their application queries and existing index installers.
- Bootstrap restores query indexes and existing uniqueness guards through the performance index plan.
- Analytics markers and archived fund settlement proofs have explicit primary-key policies.
- Removed all 25 collections from the legacy index coverage exemption list.
