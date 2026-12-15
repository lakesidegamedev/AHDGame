---
date: 2026-12-15
title: Reuse producer settlement calculations during turn processing
summary: The market computes each sector's settlement values once for both the saved update and the sector returned to the turn processor.
tags: [turns, economy, performance]
badges: [patch]
areas: [engine]
---

## What changed

- Producer settlement prepares sector updates and returned sectors in the same pass. Both the operating receipt and current inventory retain their stock records.
