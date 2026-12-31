---
date: 2026-12-31
title: Reprice frozen NPP listings on live earnings and fix sector QA issues
summary: >-
  Private NPP sectors listed for sale now reprice upward when realized earnings
  or book value rebound, so rebounding sites can no longer sell at stale
  distressed prices, alongside for-sale, finance label, notice, and quote
  clarity fixes from Andy's QA sweep.
tags: [corporations, economy, balance]
badges: [patch]
areas: [backend, frontend]
---

Private, non-foreclosed NPP sector listings now apply a live earnings and distressed-book floor across turns, the for-sale directory, the sector page, and the purchase endpoint. Genuinely losing sites keep their 0.65x book discount, player listings and foreclosed assets are untouched, and higher asking prices are never lowered.

The for-sale directory now marks mothballed sites and colors negative margins in red. Country rows on corporation finance statements now label sector counts as sectors instead of plants, market-share pies label another company's share correctly instead of "your share", passed union dispute deadlines are marked as passed, and construction quote, strategy opening, and merger conversion messages explain shortfalls and one-time fees plainly.
