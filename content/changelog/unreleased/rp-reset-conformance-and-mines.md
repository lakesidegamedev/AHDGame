---
date: 2027-01-02
title: 2027 RP mode fixes (reset checks, mining lines, maps, voting weights, and Option C mark)
summary: Fixes RP reset conformance/preflight checks, invalid opening mining lines, inverted RP macro-region GeoJSON winding, equal-weighted RP electorate/lean averaging, minor-party registration inflation, reset ordering, and adds the crossed-out House/WORLD brand mark.
tags: [economy, world, elections, ui]
badges: [patch]
areas: [backend, frontend]
---

Resets and gameplay in the condensed 2027 RP map (20 active nations, 28 macro-regions) had several concrete blockers:

- **Valid opening mining lines:** Single-region RP extraction seeding now rotates across valid ungated strategies from `SECTOR_STRATEGIES.extraction` instead of raw resource names, and derives `maximumStartingRevenue` from the selected strategy's actual deposit ceiling.
- **RP reset conformance & preflight:** `runConformanceChecks`, `buildCountryReadinessReport`, `checkUS2027Opening`, and `preflight-2027.ts` now adjust region counts, demoted background countries (`CA`, `PL`, `SE`), and 435-district House checks for `regionMode: "rp"`. Added `checkProductionLines` to catch unknown `strategyId` values.
- **Inverted RP GeoJSON winding:** Fixed CCW/inverted spherical winding on all 11 features across `public/usa-rp-regions.json`, `public/cn-rp-regions.json`, and `public/ru-rp-regions.json`, with a `d3.geoArea` regression test.
- **Population-weighted RP electorates & leans:** `deriveRpMacroRegionCells` and `censusCachedStateLean` now weight member states by authored 2027 population (`US`, `CN`, `RU`) instead of equal weight.
- **Minor-party registration rollup:** `rollupPartyOrgForRp` now divides registration shares by the full macro-region population instead of only member states where a party has a row.
- **Seed ordering & protection:** Runs `reconcileModernRegionPopulation` before `applyRpRegionRollup`; preserves GDP-weighted RP `sectorSpecializations` across resets; prevents `seedEconTierRosters` from clobbering rolled-up `statePartyOrg` rows in RP mode; updates the CN map subtitle dynamically; adds an RP guard to the player redistricting route.
- **Option C RP brand mark:** Adds the red brush X over `House` with chalk-white marker `WORLD` and red underline on the main landing page (app shell + CSP-safe static HTML), login page, and navbar when `regionMode === "rp"`.
