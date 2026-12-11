---
date: 2026-12-09
title: Allow selling formalized subsidiaries to other player corporations
summary: >-
  Parent corporation CEOs can now offer formalized subsidiaries for sale to
  independent player-run corporations, letting the buyer choose whether to keep
  the acquired company as a subsidiary or merge it on acceptance.
tags: [corporations, ui]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- Added a **Sell subsidiary** flow on the Subsidiary Group page (header action and per-subsidiary **Sell** button) so parent CEOs can offer any formalized subsidiary to an active, independent player-run corporation.
- Extended `/api/corporations/buyer-search` with `playerOnly=true` and `excludeSubsidiaries=true` filters, and added `action: "sell_subsidiary"` and `GET ?quoteTarget=` net-asset floor quotes to `/api/corporations/[id]/deals`.
- Surfaced incoming subsidiary sale offers in the buyer corporation's **Deals** tab, where the buyer CEO chooses **Keep as subsidiary** or **Merge** when accepting (or declines the offer), and surfaced pending sale offers with **Withdraw** controls on the seller's Subsidiary Group page and Deals tab.
- Reused the existing agreed-acquisition settlement pipeline so net-asset valuation floors, transfer barriers, antitrust merger review, foreign-control limits, subsidiary caps, pro-rata minority payouts, and old-parent management cleanup all apply consistently.
