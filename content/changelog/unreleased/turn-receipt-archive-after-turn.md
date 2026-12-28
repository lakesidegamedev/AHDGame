---
date: 2026-12-28
title: Shorter turns
summary: Moves the trade record archive out of the turn, so turns finish sooner.
tags: [turns, performance]
badges: [patch]
areas: [backend]
---

## What changed

- **Shorter turns**: the game saves a full record of every company's trades each turn. That save was meant to run after the turn ends, but it was running in the middle and holding everything up. It now runs afterwards.
- **Company supply chain page**: shows the previous turn's trades for about a minute after a turn, until the new record is saved.
