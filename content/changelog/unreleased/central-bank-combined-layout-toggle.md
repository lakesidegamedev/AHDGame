---
date: 2026-12-10
title: Add Separated vs Combined layout toggle on the Central Bank page
summary: >-
  Adds a persistent Separated / Combined layout switcher to the central bank
  workspace so chairs and viewers can choose between focused individual tabs
  (default) and an all-in-one single-page command desk with every monetary,
  liquidity, FX, and supervision tool visible together.
tags: [central-bank, ui]
badges: [minor]
areas: [frontend]
---

- Added a right-aligned `Separated | Combined` layout toggle to the Central Bank
  tab bar, persisted per user in `localStorage` (`ahd:central-bank-layout-mode`)
  with `Separated` as the default.
- Added `CentralBankCombinedView` (`All tools` tab when Combined is active) with
  a quick-jump anchor strip and all five policy sections stacked cleanly on one
  page: Policy rate / FOMC & mandate, Money & liquidity (QE/QT, ON RRP, M2
  breakdown), FX & balance sheet, Banking supervision & facilities, and Macro
  outlook & inflation drivers.
- Kept `My accounts` and `Admin` as sibling tabs in Combined mode and supported
  deep-linked `?tab=` URLs scrolling directly to the corresponding section.
