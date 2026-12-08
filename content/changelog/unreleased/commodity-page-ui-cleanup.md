---
date: 2026-12-07
title: Streamlined commodity detail pages with ranked household demand and collapsible economy-only countries
summary: >-
  Simplified commodity detail pages by removing prose blocks and duplicate
  supply/demand cards, adding a compact price drivers and global stock strip,
  ranking households by country alongside companies in Top consumers, and
  collapsing economy-only countries behind per-country toggles.
tags: [economy, ui]
badges: [minor]
areas: [frontend]
---

## What changed

- Replaced the multi-paragraph **What is in this price** card, redundant **Supply and demand** panel, **World totals** prose strip, **Where this market is out of balance** section, and **How households bought this** card with a single compact **Price drivers and global stock** KPI strip and a full-width price/supply-demand chart.
- Updated **Top producers** and **Top consumers** to stay 50/50 side-by-side and rank all demand sources (including **Households by country**, companies, governments, construction buyers, and background economy) together by order of magnitude with quick `All / Households / Companies` filtering and no verbose footers.
- Collapsed economy-only countries in **Regional breakdown** by default into compact 1-line summary rows with individual per-country toggles so players can open one country's regions without expanding every economy-only country.
