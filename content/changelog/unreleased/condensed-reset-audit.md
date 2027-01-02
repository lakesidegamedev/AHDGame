---
date: 2026-12-31
title: Condensed 2027 worlds pass their opening check
summary: Resetting to the large-region 2027 map no longer reports dozens of false problems, and mines on that map now start with a working production line.
tags: [economy]
badges: [patch]
areas: [backend]
---

The check that runs after a reset compared the large-region 2027 map against the full map, so every reset on it was marked incomplete. It now expects the right number of regions. The same check also catches plants that open on a production line their industry does not have, which had left most mines on that map without one.
