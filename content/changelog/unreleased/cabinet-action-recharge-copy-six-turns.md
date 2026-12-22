---
date: 2026-12-20
title: Cabinet action recharge copy corrected to six turns
summary: Cabinet offices and the Cabinet wiki page now say action charges return one every 6 turns, up to 4, matching how cabinet v2 actually recharges them.
tags: [cabinet, ui, wiki]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- The v2 recharge hint and the Cabinet wiki page were briefly published with a 24-turn cadence; the live rule recharges one charge every 6 turns (`MINISTERIAL_ACTION_ACCRUAL_TURNS`).
- `MINISTERIAL_ACTION_RECHARGE_TURNS` is removed so the copy and the charger share `MINISTERIAL_ACTION_ACCRUAL_TURNS` as their single source of truth.
- The Cabinet wiki table row, worked example and action-charge chart now follow the 6-turn recharge; an idempotent startup migration rewrites the authored page in live worlds.
