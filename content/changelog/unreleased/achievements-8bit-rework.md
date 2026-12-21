---
date: 2026-12-21
title: Rework and expand achievements with custom 8-bit logos and account-wide profile history
summary: Replaces all achievement badges with 100 bespoke 16x16 8-bit pixel logos, adds 32 new gameplay and era achievements, shows all account achievements on profiles alongside which character earned each one and when, and wires missing achievement triggers.
tags: [achievements, profile, ui]
badges: [minor]
areas: [frontend, backend]
---

Reworks the achievements system across profiles, the showcase page, settings, and API endpoints:

- Replaces generic icons with 100 custom 16x16 multi-color 8-bit SVG sprites and expands the catalog with new milestones for non-US heads of government, chamber leadership, coalitions, legislature, corporate IPOs, stock exchange trades, bond and fund investing, military command, election streaks, and historical eras.
- Displays every achievement earned across a player's account directly on character profiles, the showcase page, settings highlights, and the Discord lookup endpoint, showing which character earned each badge and the date it was earned.
- Fixes `Founding Father` so new characters earn `Taking the Oath` instead, wires triggers for Hall of Famer, Party Founder, Dealmaker, passive wealth milestones, and relaxes Completionist exclusions to reachable standard achievements.
