---
date: 2026-12-29
title: Faster turn processing for approval, coalitions, and party cleanup
summary: Turn processing now batches database reads and writes during approval snapshots, coalition votes, social axis updates, and empty party cleanup.
tags: [performance]
badges: [patch]
areas: [backend]
---

Several non-market turn steps now load and update related records together instead of making repeated per-country or per-party queries.

- Approval snapshots prime runtime country states and batch election pledge lookups across manifesto countries before scoring approvals.
- Regional approval history, approval telemetry, wealth lists, infrastructure progress, running mate resets, governor address expirations, rate smoothing, and court vacancy reminders now issue unordered bulk writes.
- Coalition disband resolution, empty party cleanup, social axis drift, and executive party lookups now batch related reads and writes instead of querying inside loops.
- Empty taxed caucuses stamp their turn marker in one update instead of opening individual transactions.
