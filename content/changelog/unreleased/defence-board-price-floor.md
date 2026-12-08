---
date: 2026-12-05
title: Posted materiel cannot be priced off a single wallet
summary: >-
  A world with player cash but no money-supply snapshot used to price a posted lot off that
  one wallet, which made materiel almost free. The money-scaled price now has a floor at a
  quarter of the anchored board price, so a posting stays a real purchase when the data is
  thin.
tags: [balance, military]
badges: [patch]
areas: [backend]
---

## What changed

- `boardBasePrice` floors the money-scaled price at `BOARD_MIN_LIQUIDITY_PRICE_SHARE` (0.25)
  of the anchored board price. A country with full data still gets the money price, and a
  rich one is still capped at the anchor; only the thin-data case is lifted off the bottom.
- The floor uses the anchored price the board would quote anyway, so the reserve target and
  the procurement window stay sized at the price postings actually pay.
- Covered by a test that a wallet-only liquidity reading prices at the floor rather than at
  the wallet share.
