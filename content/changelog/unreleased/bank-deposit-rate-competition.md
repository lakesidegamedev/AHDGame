---
date: 2026-12-18
title: Deposit rates now decide which bank wins household deposits
summary: A bank whose deposit rate beats its rivals and that stays well reserved takes a larger share of household deposits, so rates and bank strength now decide where savers go.
tags: [banking, economy]
badges: [minor]
areas: [backend]
---

## Developer notes

- `computeNpcDepositShare` divides each bank's premium over the central bank savings APY by the peer-average premium instead of the CB APY itself (still floored at 0.5pp). When the CB APY sat near its real-rate floor, every bank clamped at the 25% per-bank cap and all banks received the same share, so deposit rates no longer competed.
- Per-bank cap (0.25) and total cap (0.6) still apply, with the total cap scaled proportionally.
- The share is multiplied by the bank's confidence band: green 1, amber 0.5, red 0. A bank already on a warning band no longer targets new household deposits while it is risky.
