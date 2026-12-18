---
date: 2026-12-18
title: Fix non-storable auto-ask shortage false positive and surface sector health on corporation overview
summary: Prevent unsold non-storable outputs from falsely triggering shortage price markups on Auto pricing, align Auto asks with clearing rather than lagged posture anchors, surface low-sales and losing-sector diagnostics on Corporation Overview without inbox spam, and flag dominant rivals in Market Position.
tags: [corporations, economy, ui]
badges: [patch]
areas: [economy, frontend]
---

## What changed

- **Pricing engine (`productionInputOrders`, `producerPhysicalPreparation`)**: Carried prior `offeredUnits` across all settled products instead of only advertising, and fell back to `askBracketByOutput` in order preparation so unsold non-storable outputs (such as `network_services`) are no longer treated as sold out when `bookPressure > 1`. Pure Auto (`targetMarkup === 0`) now tracks last turn's clearing price directly instead of lagging behind `postureAnchor`.
- **Corporation Overview**: Added an in-page Operations attention card for CEOs (hand-run and autopilot) summarizing sectors selling under half of output, delivery-limited sectors, and losing sectors with direct links to the worst-affected sector.
- **Sector Market Position**: Added a concentrated-supply warning when a single rival holds 50% or more of the local market.
