---
date: 2026-12-10
title: Cleaner Market Bonds and Commodities tables, inline bond buying, and lifted sovereign bond cap
summary: >-
  Defaulted bonds are now hidden by default on the Market Bonds tab with inline buying from each row, the 25% per-holder sovereign bond cap is lifted, and the Commodities tab adds clickable commodity icons, compact price-cap badges, and visual supply/demand bars.
tags: [economy, markets, ui]
badges: [minor]
areas: [fullstack]
---

## What changed

- Hide defaulted bonds by default in the Market Bonds table and add a Show defaulted toggle when defaulted issues are present.
- Add inline Buy (and Sell when holding sold-out issues) buttons on each bond row so players can trade directly in a modal without leaving their page, filter, or sort position.
- Replace multi-line sovereign credit notices in Bonds table rows with compact credit rating badges (full risk disclosure stays on hover and inside the Trade modal).
- Permanently remove the 25% per-holder sovereign bond cap on player and player-corporation bond purchases while keeping the 25% diversification limit for automated index funds and NPP corporate treasuries.
- Add clickable commodity monogram icons beside each commodity name on the Commodities tab, remove the redundant Detail link, move long price-cap explanations into an `At cap` tooltip, and replace stacked supply/demand numbers with proportional bars and an integer-reconciled breakdown tooltip.
