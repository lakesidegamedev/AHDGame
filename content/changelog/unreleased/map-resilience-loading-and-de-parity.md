---
date: 2026-12-15
title: Map and page recovery
summary: Retry country map geometry when it fails to load, use a simpler page loading screen, and reload directly from the app error screen.
tags: [maps, accessibility, localization]
badges: [patch]
areas: [frontend]
---

## What changed

- Retry loading map geometry while keeping the atlas table and region navigation available.
- The page loading screen fits narrow displays and announces its status to screen readers.
- The app error screen offers a full reload and a selectable reference for manual copying if clipboard access fails.
- German translations cover the election atlas and market group views. The German landing description includes the current playable countries, and the build readout describes unfilled paid orders at buyers' price limits.
