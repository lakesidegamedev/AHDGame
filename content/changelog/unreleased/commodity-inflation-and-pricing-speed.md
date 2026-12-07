---
date: 2026-12-01
title: Align Central Bank inflation breakdown and speed up commodity price response
summary: >-
  The Central Bank inflation breakdown now reads the same rate-of-change
  commodity, FX, housing, output-gap, credibility and money-supply inputs as
  the turn engine, commodity cost-push blends 12-turn and 24-turn trends with
  household staples, and funded commodity prices adjust faster to shocks while
  keeping calm markets smooth.
tags: [economy, inflation, commodities, central-bank]
badges: [patch]
areas: [engine]
---

## What changed

- Central Bank inflation drivers and admin diagnostics now match the turn engine's rate-of-change commodity and FX signals, housing cost pressure, prior-turn money-supply snapshot, output gap, credibility multiplier, and currency-jurisdiction savings flows instead of showing frozen base-price levels.
- Commodity inflation cost-push blends 12-turn and 24-turn national price trends with an outlier-safe household-basket weighted median and allows up to `-2.0 pp` disinflationary drag when prices broadly fall.
- Funded commodity pricing decouples published price pace (`4%/turn`) from scarcity memory pace (`2.5%/turn`), applies shock-responsive drift across all funded legs so surges and gluts reprice faster without whipping calm noise, and reconciles price attribution when pacing or ceilings clamp the global price.
