---
date: 2026-12-09
title: Redesign corporate sector detail workspace across Overview, Operations, Market and People
summary: >-
  Declutters the sector detail page across four tabs with unified capacity and
  mothball controls, reconciled profit and internal supply bridges, live
  strategy and pricing projections, a visual supply chain breakdown, and
  interactive wage, union-busting and raid previews.
tags: [corporations, economy, labour]
badges: [minor]
areas: [frontend, backend]
---

## Overview tab

- Removed the duplicate build button inside the facilities card and unified
  mothballing into the active capacity slider (0% to 100%, immediate Mothball
  action, quick presets, and cold upkeep per turn).
- Moved state freight load and one-hop TEU footprint into a dedicated visual
  State freight card in the right sidebar beneath Market position.
- Added raw facility wear per turn and per day inside the Wear and tear tooltip.
- Removed the duplicate unit breakdown inside Market and money, added a compact
  Per turn, Daily and Annual timescale switcher, bridged Operating profit plus
  Government subsidy to Total sector cash profit plus Own-site transfers memo,
  and docked the collapsed three-channel Site modifiers drawer inside Market and
  money.

## Operations tab

- Added live funded projections and a compact timescale toggle to Operating
  strategy, fixed missing minus signs on negative profit deltas, and folded
  locked strategies into a collapsible drawer.
- Restored Cost-plus pricing on funded worlds with settled run receipts, kept
  Auto always visible and highlighted when active, removed lane jargon, added
  live unit-sales and profit projections using the market preference curve, and
  folded supply priority and stockpiling toggles into Sales and supply rules.
- Wired the explicit full-run stockpiling opt-in (`runFullToStockpile`) into
  the funded producer planner so storable sectors whose CEO turns it on keep
  running active capacity in full through gluts and losses without changing
  existing stockpiling sectors, while service sectors hide the toggle.
- Cleaned up Extraction Resource availability on Operations: removed verbose
  header copy and the zero-deposit alert wall, hid resources with no deposits in
  the state, added compact timescale scaling, utilization bars and inline
  expansion chips for tight deposits, and collapsed absent-resource expansion
  links behind an optional toggle.

## Market and supply tab

- Fixed Market position revenue on funded worlds to show realized sector revenue
  reconciled with total market and share, and replaced bottom prose blocks with
  compact Revenue, Room to build and Takeover risk tiles.
- Replaced the separate Last settled sales block with a visual three-stage
  supply chain summary, corp-first input cards reconciled from settled receipt
  units, unified output placement cards, and a Supply chain totals box.
- Removed the legacy Margins panel from Market and supply on plants worlds now
  that Site modifiers lives inside Overview.

## People tab

- Unified Workforce and wage policy with a compact timescale toggle, three
  summary tiles, quick presets, and a four-tile live impact preview for wage
  bill, cash change, unionization drift target and staffing fill.
- Combined Union status, standing wage premium and strike threshold gauge with
  the CEO union-busting odds and formatted cost deck and the Union Leader
  organizing and deterministic head-to-head raid approval preview.
