---
date: 2026-12-18
title: Clearer warnings for unsold output, auto pricing and expansion risk
summary: Sector pages now say when your automatic asking price sits above the market, explain on the Overview why output went unsold with a shortcut to pricing, and show the demand and forecast warnings in the capacity build dialog.
tags: [corporations, ui]
badges: [patch]
areas: [frontend]
---

## What changed

- Sector Overview: when output went unsold because your asking price was above what buyers paid, the alert now shows that comparison and offers a shortcut to the Pricing panel.
- Pricing and sales: an automatic ask that sits above the market price is labelled as above market instead of "Adaptive steady", with the asking and paid prices spelled out, and the per-output table shows last turn's real ask.
- Capacity build dialog: the demand risk warning now appears when adding capacity to a sector you already operate, and the profit and payback figures state that they hold last turn's price, sales and run rate flat.
