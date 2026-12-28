---
date: 2026-12-27
title: Multi-currency wallet and wire transfer guidance
summary: >-
  Players whose cash is held in a foreign currency now see a clear prompt to
  convert it, and wire transfers explain how currencies move and flag when the
  selected currency has no cash but another balance does.
tags: [forex, portfolio, ui]
badges: [patch]
areas: [frontend]
---

## What changed

- The currency wallet calls out when the home-currency cash balance is empty but foreign-currency cash is held, showing each funded foreign balance with its home-currency equivalent and a direct Convert link that opens the Forex trade modal with the pair preselected.
- Wire transfer cards explain that the selected currency travels with the transfer and that the recipient can convert it in Forex. When the selected currency has no cash but another currency is funded, the card names that funded balance instead of only failing on submit.
- Wire transfers default to the home currency while home cash is available, and fall back to a funded foreign currency when home cash is empty.
