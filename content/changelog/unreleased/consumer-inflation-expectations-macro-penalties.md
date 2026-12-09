---
date: 2026-12-09
title: Adaptive consumer inflation expectations, macro price-stability penalties, and Central Bank outlook
summary: >-
  Adds opt-in adaptive consumer inflation and deflation expectations, household
  intertemporal durable demand shifts, stronger corporate, fiscal, political,
  and Crisis V2 price-instability penalties, and unified 6-turn policy-hold
  forecasts on the Central Bank overview.
tags: [economy, central-bank, inflation, deflation, crises, ui]
badges: [minor]
areas: [backend, frontend, engine]
---

## What changed

- Added opt-in adaptive consumer inflation expectations (`gameConfig.consumerInflationExpectationsEnabled`, off by default and toggleable in the Central Bank Admin tab) that track expected CPI and consecutive off-target inflation or deflation streaks each turn.
- Extended Inflation V2 under expectations mode with real-rate monetary anchoring against expected CPI, a smooth Volcker tightening ramp, symmetric mean-reversion fade as expectations de-anchor, and a `-6.0%` deflation floor.
- Wired intertemporal household durable demand so entrenched deflation defers up to `45%` of durable purchases (with withheld cash remaining in household wallets and bank deposits while essentials stay `0%` deferred), high expected inflation front-loads up to `30%`, bargain-price elasticity damps in deflation, and M4 demand-scale plateau unlocks pause under deep deflation.
- Strengthened price-instability consequences across corporations, politicians, and monetary authorities: downward nominal wage rigidity, corporate bond deflation credit spreads (`+0.50` to `+2.50 pp`) surfaced on Credit Rating and bond issuance/refinancing, `-4%` deflation tax-base drag, steeper approval and election referendum penalties, Chair scrutiny growth-relief capping and passive-streak escalation, FOMC activity-aware Taylor targets, and two new Crisis V2 emergencies (`emergent-deflation-trap` and `emergent-inflation-crisis`), plus clamping Crisis V2 `inflationGap` at `0` so deflation no longer calms unrest.
- Added **Expected CPI** series, overlay, and unified 6-turn policy-hold forecast (`History | +6t forecast`) to the Central Bank **Economic trends** chart alongside a compact **Consumer expectations & macro outlook** KPI and durable-demand gauge strip.
