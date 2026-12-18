---
date: 2026-12-18
title: Unify Corporation, Sector, and market toolbar controls and mobile layouts
summary: Standardize compact 32px toolbar controls across Corporation, Sector, Stock Market, Central Bank, and Budget interfaces, streamline two-level SuperTabNav chrome, consolidate stacked Sectors filters and mobile sorting into one toolbar, add a top-of-overview Sector triage strip with Adjust pricing actions, and replace horizontal Pricing projection tables on mobile with stacked output cards.
tags: [corporations, ui, mobile]
badges: [patch]
areas: [frontend]
---

## What changed

- **Shared toolbar & tab consistency (`Toolbar`, `DenseKit`, `SuperTabNav`, `WatchButton`, `ShareGamePage`)**: Introduced shared `h-8` toolbar primitives (`Toolbar`, `ToolbarSelect`, `ToolbarInput`, `ToolbarButton`, `ToolbarToggle`), aligned `Segmented`, `SmallButton`, `WatchButton`, and `ShareGamePage` to consistent compact `32px` sizing across mobile and desktop, and gave `SuperTabNav` sub-tabs a quieter recessed bar.
- **Corporation Overview, Sectors & Financials (`SectorCards`, `OverviewTab`, `SectorsTab`, `FinancialsTab`, `SectorRow`)**: Consolidated filters, time-period toggles, and mobile sort controls into one unified `DenseSection` toolbar, flagged losing mobile cards with left error borders, and switched the Sectors tab phone metric grid from 4 columns to 2 columns below `sm`.
- **Sector Detail & sibling views (`SectorAttentionBanner`, `HeroCard`, `SectorWorkspaceTabs`, `PeriodToggle`, `PricingPanel`, `BondTable`, `ExchangeSelector`, `MarketHub`, `CentralBankClient`, `OmnibusControlsRibbon`)**: Added a top-of-Overview triage strip for unsold output, operating losses, and dominant rivals with one-tap `Adjust pricing` / `View market` actions, rendered stacked mobile Pricing projection cards, aligned `SectorWorkspaceTabs` and Hero metadata links, and brought sibling stock/bond/central-bank/budget toolbars onto matching `h-8` control sizing.
