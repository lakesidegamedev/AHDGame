---
date: 2026-12-15
title: Improve keyboard navigation in the Market
summary: Use the arrow keys, Home, and End to move between Market tabs, then press Enter or Space to open the focused tab.
tags: [market, accessibility, crises]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- Link Market tabs to their panels for assistive technology and mount panel content only after activation.
- Move crisis interaction creation into its own module to remove the import cycle through crisis templates and option actions.
