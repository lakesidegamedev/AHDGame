---
date: 2026-12-17
title: Toggle US FOMC rate meetings
summary: Admins can disable US FOMC rate meetings so the Federal Chair sets the prime rate directly under the same cooldown, rate limits, and term budget while board seats and nominations stay in place.
tags: [economy, central-bank, admin]
badges: [minor]
areas: [backend, frontend, engine]
---

When US FOMC rate meetings are disabled, the Federal Chair sets the prime rate directly. The same cooldown, delta limits, and per-term budget still apply. The FOMC board stays available for nominations and Senate confirmations, and the FOMC tab shows that rate meetings are disabled. An open rate vote is cancelled when meetings are switched off. Seat terms and the rate-change budget continue to roll over while meetings are off.

## Developer notes

- Autonomous Federal Chairs share the same per-term move budget as player Chairs.
