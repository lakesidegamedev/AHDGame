---
date: 2026-12-19
title: Extraction deposits named in the idle meter and charged once
summary: Mines in states that lack part of the extraction recipe no longer have the missing-resource share charged twice, and idle extraction capacity is now attributed to deposits instead of "Other limits".
tags: [economy, extraction, mines]
badges: [patch]
areas: [backend]
---

## What changed

Extraction capacity held back by a state's deposits is now charged once. Previously a mine whose state held only part of the extraction recipe (for example coal and timber but no oil or iron) had the missing-resource share applied to its output twice, cutting production to roughly one hundredth of what the deposits allowed.

The idle capacity meter on the sector Plants tab now shows **Deposits ran short** for capacity held back by geology instead of folding it into "Other limits".
