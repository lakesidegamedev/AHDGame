---
date: 2027-01-02
title: Unused economy features removed from the code
summary: >-
  Eight economy features that were never switched on in a running world have
  been deleted. Prices, wages, budgets and crises work exactly as before.
tags: [economy, maintenance]
badges: [patch]
areas: [backend]
---

Eight economy features had been built but were not in use in any running world.
They covered an older way of adding consumer demand, a recovery programme for the
previous market, household spending from income only, a softer price ceiling, a
fixed wage share target, paying leftover public money to households, carrying
unspent public budgets forward, and a market adjustment event.

The code is now gone. Nothing changes in play. An economy reset also clears any
old setting still stored for them.
