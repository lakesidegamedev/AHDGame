---
date: 2026-12-13
title: Post meeting-driven prime rate changes to the country channel
summary: >-
  A rate moved by a carried FOMC motion now posts the same Discord embed as a chair's manual change, instead of landing only in the banking audit log.
tags: [discord, central-bank]
badges: [patch]
areas: [backend]
---

## What changed

- A rate change resolved by a meeting posts to the country game webhook, and to every member of a shared central bank, from both the ballot path and the turn phase.
- The embed comes from `buildPrimeRateChangeEmbed`, so the title, basis points, chair line and reason match a manual change.
