---
date: 2026-12-21
title: Wire monopoly economics into live turn costs and R&D, and add inflation-adjusted price vital signs
summary: Applies natural-monopoly scale savings and uncontested monopoly X-inefficiency to live sector operating costs, applies Schumpeterian R&D breakthrough multipliers to dominant innovators, and adds inflation-adjusted medianRealPriceMultiple to economic vital signs.
tags: [economy, corporations, markets]
badges: [patch]
areas: [backend]
---

Wires `assessMonopolyEconomics` into live turn settlement so natural-monopoly scale savings and uncontested monopoly operating bloat affect real sector operating costs and R&D breakthrough odds rather than only appearing in the 5-Second Receipt UI. Also adds `medianRealPriceMultiple` (normalized by cumulative national `priceIndex`) to `economicVitalSigns.goods` so multi-decade cumulative inflation is no longer misread as unindexed price distortion.
