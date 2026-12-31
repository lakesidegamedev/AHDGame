---
date: 2026-12-31
title: Clearer sector purchase, reserve preview, and commodity base messaging
summary: >-
  Buying a listed sector now clears the old listing immediately on success,
  lender and merge conflicts use plain English, build previews report
  operating-reserve affordability directly, and the commodity base-price tooltip
  clarifies anchor vs display currency units.
tags: [corporations, markets]
badges: [patch]
areas: [backend, frontend]
---

Purchasing a listed sector now clears the FOR SALE badge and old owner state immediately while redirecting to your company. Lender-lease conflicts and existing-site secured-construction merge blocks now explain what is holding the purchase up in plain English.

Build previews now include `affordableAfterReserve` alongside `affordable` so callers can tell immediately when an order would dip below the operating reserve. The commodities table tooltip for **vs original base** now explains that both prices are compared in world anchor units while the **Price** column converts to your selected currency.
