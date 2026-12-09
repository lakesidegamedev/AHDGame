---
date: 2026-12-09
title: Retire obsolete country pre-move snapshot fixtures
summary: Remove all 28 pre-move country JSON snapshot files (174,542 lines) after country folder migration finished.
tags: [cleanup, countries, debloat]
badges: [patch]
areas: [backend]
---

Removes the 28 remaining pre-move country snapshot JSON files from `src/lib/countries/__snapshots__/`, cutting 174,542 lines of migration fixture data while keeping them recoverable in git history.
