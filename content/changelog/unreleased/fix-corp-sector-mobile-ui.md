---
date: 2026-12-18
title: Improve Corporation and Sector mobile sorting, triage alerts, and pricing layout
summary: Add mobile sector sorting controls on Corporation Overview and Sectors tabs, highlight losing mobile sector cards with wider mobile metric grids, add a top-of-overview triage banner with direct Adjust pricing actions on Sector Detail, round fractional market shares, and render mobile projection cards in Pricing & sales.
tags: [corporations, ui, mobile]
badges: [patch]
areas: [frontend]
---

## What changed

- **Corporation Overview & Sectors tab (`SectorCards`, `OverviewTab`, `SectorsTab`, `SectorRow`)**: Added mobile sort controls (including lowest-profit-first ordering), left error borders on losing mobile sector cards, touch-friendly card headers and detail links, and switched the phone metric grid on the Sectors tab from 4 columns to 2 columns below `sm`.
- **Sector Detail (`SectorAttentionBanner`, `HeroCard`, `SectorWorkspaceTabs`, `PricingPanel`)**: Added a top-of-Overview triage strip surfacing unsold output, operating loss, and concentrated rival share with one-tap `Adjust pricing` / `View market` actions, rounded fractional market shares in `HeroCard`, tightened mobile spacing, and added stacked mobile output projection cards in `PricingPanel`.
