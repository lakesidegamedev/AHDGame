---
date: 2026-12-10
title: Small savings interest adds up between quarterly payouts
summary: Quarterly savings keeps fractional interest until it adds up to a payable amount in the account currency.
tags: [finance, banking, savings]
badges: [patch]
areas: [engine]
---

## Developer notes

- Accrue interest before applying the currency's payout precision.
- Keep the unpaid fraction in the existing pending-interest balance for the next quarter.
