---
date: 2026-12-19
title: Legacy Eurozone inflation anchor support and starved demand-ramp catch-up
summary: Applies the shared ECB monetary-union inflation anchor on legacy eurozoneEnabled worlds and lets deeply starved economies with healthy market fills recover past extraction deposit ceilings.
tags: [economy, inflation, central-bank, markets]
badges: [patch]
areas: [backend]
---

- Legacy Eurozone worlds configured with `eurozoneEnabled` and `euroAdoptedCountries` now route member inflation, expectations, and central bank outlook queries through ECB with the real-GDP-weighted union anchor.
- Economies sitting far below installed capacity with slack labor, at least 85% market fill, and calm prices now recover up to 5% per turn (tapering to 2%) even while raw extraction deposits are near ceiling.
