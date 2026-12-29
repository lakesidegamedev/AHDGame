---
date: 2026-12-29
title: All 20 core countries ready and bootstrapped in 1979
summary: >-
  1979 now builds a full world with all 20 core countries joinable, seeded from
  authored 1979 data. Japan also passes for 1953, and France, Brazil and Turkey
  pass for 1999.
# Free text. What the change was about: economy, elections, balance, corporations.
tags: [politics, world]
# How big this change is, which sets how it is grouped in the release post.
# One of: major | minor | patch | hotfix
badges: [minor]
# Which part of the code moved. Any of: backend | frontend | fullstack | engine
areas: [backend]
---

## What changed

- The 1979 world bootstrap now seeds regions, parties, party organizations, demographics, census vectors, regional metrics, baselines and budgets for India, Australia, South Korea, Taiwan, Saudi Arabia, Iran, Mexico and South Africa. All 20 core countries are player-joinable.
- Added authored 1979 census and regional metric bundles for those eight countries, with no 2027 fallback, plus the 1979 bootstrap integration fixture in CI.
- Anchored the eight countries' 1979 GDP, population and exchange rates to World Bank WDI 1979 data (Taiwan to the countryeconomy 1979 series): India $153.0B, Australia $135.6B, South Korea $68.1B, Taiwan $33.9B, Saudi Arabia $111.9B, Iran $90.4B, Mexico $134.5B and South Africa $63.0B.
- Fixed the 1979 commodity price scale and Nigeria's 1979 party-organization vote table. Ukraine now seeds as its own 1979 country.
- Removed Japan's deferred 1953 admin diagnostics blocker with vacant-chamber expectations.
- Extended only existing era-valid party seeds for France, Brazil and Turkey in 1999.
