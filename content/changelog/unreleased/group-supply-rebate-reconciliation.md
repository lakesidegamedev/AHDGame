---
date: 2026-12-18
title: Group supply rebates reconciled across sector reports and corporate taxes
summary: Free and discounted group commodity transfers now appear on sector input cards, sector P&L, corporate financials, and corporate tax bases.
tags: [corporations, groups, economy]
badges: [patch]
areas: [fullstack]
---

When a corporate group uses Group Members First with a supply discount (up to 100% free transfers), closing rebates are now reconciled into each participating sector's P&L, input breakdown, corporate financial statements, and corporate tax base.

- **Sellers:** Rebated intra-group sales are netted from realized revenue before corporate taxes, compliance, overhead, and subsidies are calculated, and appear as an explicit rebate line on the sector Money tab and corporate Financials.
- **Buyers:** Received intra-group rebates appear as a dedicated group-supply split on sector Inputs & Outputs cards, a cost credit on the sector Money and Margins panels, and a line item on corporate Financials and CEO Budget views.
