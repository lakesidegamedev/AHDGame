---
date: 2026-12-28
title: Faster company and sector pages
summary: Company, sector and commodity pages no longer reread every sector in the world on each visit, which frees up the servers between and during turns.
tags: [performance]
badges: [patch]
areas: [backend]
---

Several shared lookups were meant to be read once and reused for a short time, but every visit was loading them again. In a world with tens of thousands of sectors that kept the servers busy around the clock. Visits now share one read. Your own company's sites are still read fresh every time you open a sector page.
