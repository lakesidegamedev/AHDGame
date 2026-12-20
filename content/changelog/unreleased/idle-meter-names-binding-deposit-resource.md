---
date: 2026-12-19
title: Idle meter names the deposit resource holding a mine back
summary: The run meter on a deposit-capped mine now says which resource its deposit ran short of, and its capacity figure is capped at the units that did not run. The Other limits tooltip no longer blames a rounding gap.
tags: [economy, extraction, mines]
badges: [patch]
areas: [fullstack]
---

## What changed

On a mine held back by its state's deposit, the idle capacity row now reads "Deposits ran short: Iron Ore" (using the resource that binds the mine) and its tooltip says the region does not hold enough of that resource. The units shown for that row are capped at the capacity that did not run, so the meter still adds up to installed capacity.

The "Other limits" tooltip no longer gives "a rounding gap" as an example.
