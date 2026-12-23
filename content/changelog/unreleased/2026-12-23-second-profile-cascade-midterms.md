---
date: 2026-12-23
title: Second profile mode, Tech Grid Cascade disaster chain, and midterm penalty fixes
summary: Adds an admin toggle for distinct-country second profiles with player character switching, a 4-stage Tech Grid Cascade to Continental Shock disaster chain, and fixes for US midterm opposition penalties on presidential transitions and special elections.
tags: [gameplay, crises, elections]
badges: [minor]
areas: [fullstack]
---

- **Second profile mode:** Admins can enable second profile mode so players can create a second character in a different country, switch between their own profiles from the navbar, and safely retire one profile without losing access to the other. Direct campaign fund transfers between characters on the same account are blocked.
- **Tech Grid Cascade to Continental Shock:** Adds an admin-triggered 4-stage global disaster chain (Geomagnetic and Orbital Surge, Cascading Grid and Cloud Failure, Tech Credit and Supply-Chain Freeze, and Continental Compound Shock) that automatically advances as each stage expires.
- **Midterm penalty fixes and decay:** During the first two years of a US presidential term (leading into midterms), the sitting President's party now faces accelerated organization decay (half inactivity grace, 1.75x unit decay) and 3x passive voter registration decay, returning to baseline for the last two years of the term and re-triggering if re-elected. US midterm opposition penalties also now always key off the live sitting President's party and cover US special elections without an explicit election year.
