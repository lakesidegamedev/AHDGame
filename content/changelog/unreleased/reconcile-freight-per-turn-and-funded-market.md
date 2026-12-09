---
date: 2026-12-09
title: Reconcile State freight card and Freight commodity page per turn
summary: >-
  Aligns State freight on sector pages with the Freight commodity page in
  per-turn TEU units and replaces the inactive legacy 150% sourcing cap warning
  on funded worlds with the settled state and national freight market balance.
tags: [corporations, economy, ui]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- **Funded worlds**: The **State freight** card on sector pages now displays the settled per-turn state supply, state demand, state net balance, and national book balance matching `/commodity/freight` instead of the inactive legacy sourcing-network 150% cap. The Build capacity dialog also stops showing the legacy out-of-state freight block warning on funded worlds, and `/commodity/freight` omits the legacy sourcing-network panel while explaining state-first clearing into the national book.
- **Per-turn units everywhere**: Converted `freightNetwork`, legacy `StateFreightCard`, and `FreightNetworkPanel` from 24-turn daily TEU figures to per-turn `TEU/turn` units so every freight figure across sector pages and `/commodity/freight` uses the same basis.
