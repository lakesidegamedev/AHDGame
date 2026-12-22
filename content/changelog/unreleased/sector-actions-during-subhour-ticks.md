---
date: 2026-12-22
title: Sector actions no longer fail with a funds or currency conflict during background ticks
summary: Founding, building capacity, retooling and other cash-backed site actions now go through while the hourly market and NPP background ticks hold the processing lock, instead of returning a misleading "Corporate funds or currency changed" conflict.
tags: [economy, corporations]
badges: [patch]
areas: [backend]
---

## What changed

The site cash transaction refused to write whenever any processing lock was held, including the short sub-hour market and NPP ticks that the action routes deliberately allow player actions through. Those ticks no longer block sector actions; a real turn lock still does.
