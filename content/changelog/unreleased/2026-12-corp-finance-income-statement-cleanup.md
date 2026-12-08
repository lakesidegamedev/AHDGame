---
date: 2026-12-08
title: Streamlined corporation financials, Cash flow tab, and subsidy waterfall
summary: >-
  Separated recorded income and cash bridge into dedicated controls, removed the
  always-on zero Cash arrears card from the top of Financials, and moved Subsidy
  received after Gross profit so the operating waterfall reconciles top-to-bottom.
tags: [corporations, finance, ui]
badges: [minor]
areas: [frontend]
---

## What changed

- **Subsidy received waterfall**: Moved `Subsidy received` from under Gross revenue to right after `Gross profit` as a positive green addition feeding directly into `Operating income`, removing the "not in gross revenue" caveat so every subtotal adds up cleanly.
- **No duplicate recorded and forecast cards**: Replaced the stacked `Turn N, recorded` card with a `Forecast (next turn)` / `Recorded (Turn N)` switcher inside the Income statement header and a dedicated `Cash flow (Turn N)` tab for the opening-to-closing cash bridge.
- **Cash arrears**: Removed the prominent Cash arrears card from the top of the Income statement. Non-zero arrears appear unscaled on the Cash flow tab (and in Corporation Notices), while `$0 / $0` balances stay hidden.
- **Cleaner Direct costs**: Moved non-zero construction memo rows into a Capital expenditure memo footer below Retained and hid `$0` memo lines.
