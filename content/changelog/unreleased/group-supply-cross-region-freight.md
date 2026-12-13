---
date: 2026-12-12
title: Group supply can deliver across regions, and pays freight to do it
summary: A group can now move its own output between states and countries, charged at the public freight rate for the haul.
badges: [minor]
tags: [corporations, freight, logistics]
areas: [backend]
---

- A group's own supply no longer stops at a state line. A delivery across states, or across a border on an open trade route, now clears as a group lane.
- Only a delivery inside the same state skips freight. Every other lane is charged the public rate the sourcing pass would have charged for the same haul, paid by the receiving site and counted in its costs.
- Cross-border lanes need an open trade route, so a group preference still cannot bypass an embargo.

## Developer notes

- `groupSupplyLaneQuote` replaces the same-state/same-country test in `coordinateGroupBook`. It fails closed: no route, no rate, or no open trade route means no lane.
- `CoordinationBook.freight` carries the public rate per unit per state-line crossing. Callers that omit it keep the previous co-located-only behaviour.
- Receipts carry `freightAnchor`/`freightPerUnitAnchor`/`freightHops`; `groupInputCost` adds the freight (pro-rated to consumed units) to the buyer's input cost.
- Carrier revenue for these hauls is not in this change: it belongs on the lagged freight-billing apportionment.
