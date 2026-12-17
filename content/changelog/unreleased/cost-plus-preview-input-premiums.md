---
date: 2026-12-17
title: Include missing-input premiums in cost-plus previews
summary: The sector Pricing tab now uses the latest settled production costs, including missing-input premiums, for its cost-plus estimate. Past asking prices and sales are unchanged.
tags: [corporations, pricing]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- Keep the latest run's unit cost separate from the historical cost basis attached to its posted ask. No changes to market clearing or settlement.
