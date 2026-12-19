---
date: 2026-12-19
title: Sector build quotes stay available while a turn processes
summary: Sector build quotes no longer fail during the short window while the hourly turn is settling.
tags: [corporations, fix]
badges: [patch]
areas: [fullstack]
---

## What changed

- Pricing a capacity build, a new build site or a bulk sector build now works while the hourly turn is processing; only confirming the build waits for the turn to finish.
