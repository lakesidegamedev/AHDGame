---
date: 2026-12-21
title: Filter Market share chart by commodity, market scope, and corporate producers
summary: >-
  Added Commodity, Market scope (Global, Home country, or operating
  countries), and Companies vs Total supply filters to the Corporation Charts
  Market share panel, increased precision for small percentages, and fixed the
  translucent sticky sub-tab header bar on mobile.
tags: [corporations, commodities, ui]
badges: [patch]
areas: [fullstack]
---

- Added **Commodity**, **Market** (`Global`, `Home: <Country>`, and operating countries), and **Supply basis** (`Companies` vs `Total supply`) filters to the Market share chart under Corporation > Finance > Charts.
- Defaulted to the corporation's home country (when it has output there) and corporate-producer supply so player and NPP company market share is immediately readable instead of diluted by worldwide background supply.
- Recorded per-country commodity output in turn history snapshots going forward and reconstructed historical country splits from company books, stored country output, or sector revenue.
- Gave the sticky sub-tab header container in `SuperTabNav` an opaque card background so scrolled panel controls no longer bleed through behind it.
