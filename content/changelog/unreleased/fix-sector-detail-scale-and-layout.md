---
date: 2026-12-09
title: Fix oversized text, clipped cards and own-site value scaling on sector detail page
summary: >-
  Replaces undefined text-caption and text-body-md classes that fell back to
  16px across the sector detail workspace, fixes clipped sidebar and modifier
  cards, switches the capacity slider to the themed Slider control, deduplicates
  unserved product notes, and fixes double-divided own-site output values.
tags: [corporations, ui]
badges: [patch]
areas: [frontend]
---

- Replaced all undefined `text-caption` and `text-body-md` classes across sector
  detail panels and union organizing decks with real scale tokens (`text-body-sm`
  12px and `text-body` 14px), bringing toggles, presets, badges, table headers
  and labels back to the same scale as the corporation page.
- Updated `PeriodToggle`, `CapacityRecovery`, `PricingPanel`, `InputsOutputsPanel`
  and `WageLevelPanel` controls to compact `PILL_TRACK` / `pillClass` sizing and
  replaced the raw range input in `CapacityRecovery` with the themed `Slider`.
- Fixed `StateFreightCard` title truncation ("Sta..."), inverted label/value
  sizing, `MarketMoneyPanel` unit-economics wrapping and break-even card spacing,
  and stacked the three `SiteModifiersDrawer` channels vertically so long labels
  and surcharges no longer clip or overflow.
- Deduplicated unserved product notes per commodity in `MarketPositionPanel` and
  fixed `InputsOutputsPanel` own-site output value scaling so per-turn values
  are not divided by 24 a second time and reconcile cleanly with Supply chain
  totals.
