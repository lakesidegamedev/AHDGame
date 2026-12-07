---
date: 2026-12-01
title: Settle whole household purchases across sellers
summary: >-
  With whole-unit household orders enabled, each household buys a whole
  quantity per commodity across sellers and shopping routes.
tags: [economy, markets]
badges: [patch]
areas: [engine]
---

## What changed

- Preserve affordable demand across price steps and store routes until the household’s total is known.
- Sellers retain any unpurchased fractions and households keep the cash for them.
- Market reports and electricity dispatch reflect the settled purchases.
