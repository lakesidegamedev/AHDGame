---
date: 2026-12-17
title: Use the latest production costs in cost-plus previews
summary: The cost-plus preview now uses your site's latest production costs, including the premium for missing supplies. The explanation of last turn's asking price still shows the costs used at the time.
tags: [corporations, economy]
badges: [patch]
areas: [fullstack]
---

## Developer notes

- Use the funded producer's cost calculation for the preview, with the site's visible recipe and reference prices. No trades, charges or balances are changed.
