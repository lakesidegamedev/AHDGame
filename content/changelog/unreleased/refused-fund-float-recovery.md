---
date: 2026-11-30
title: Release fund trades refused before settlement
summary: >-
  A fund trade refused before any cash or shares moved can release its pending
  quote so the fund can trade again.
tags: [economy, funds, banking]
badges: [patch]
areas: [engine]
---

## What changed

- Recover a refused fund trade whose journal confirms that no leg or projection applied.
