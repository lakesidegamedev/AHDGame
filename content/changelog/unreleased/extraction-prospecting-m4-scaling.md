---
date: 2026-12-22
title: Prospecting scales for booming demand and stops false supply walls
summary: Geological prospecting now scales with full-economy basin potential and active shortage demand, NPP miners stop dogpiling surplus deposits, and the M4 ramp only brakes for real raw-material shortages.
tags: [economy, extraction, prospecting]
badges: [minor]
areas: [backend]
---

## What changed

- **Stronger prospecting in mature basins:** Raised prospecting basin potential (`iron` 500x, `coal` 600x, `timber` 400x, `oil` 1,500x, `natural_gas` 1,600x, `rare_earth` 100x seeded baselines) and lifted the enhanced-recovery floor from 0.15x (5% cap) to 0.50x (12% cap) so heavily prospected states stay responsive as industrial demand scales.
- **Shortage-responsive discovery and elastic deposits:** When a raw resource enters genuine shortage (`demand > supply`), prospecting yields boost up to 1.5x and active sliding deposits open up to +20% extra elastic headroom, while surplus markets stay unchanged with no overnight oversupply shock.
- **Smarter NPP prospecting:** NPP mining companies now skip resources in clear global surplus and cap concurrent active NPP surveys at 3 per state and resource so dozens of AI miners no longer dogpile the same state.
- **Accurate M4 physical supply wall:** Overbuilt mining equipment no longer locks the M4 demand ramp in a permanent `physical_supply_wall` while raw extractable commodities are fully supplied; the brake still engages smoothly whenever actual extractable fill rates drop.
