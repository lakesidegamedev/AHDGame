---
date: 2026-12-22
title: Sold-out automatic sellers hold their asking price
summary: Pure automatic sellers that sold out their full offer on a balanced or tight market no longer slash their asking price down to a lane average dragged lower by cheaper competitors.
tags: [economy, markets]
badges: [patch]
areas: [backend]
---

## What changed

- Pure automatic sellers (`Auto` pricing with no manual discount or premium) that sold out 100% of their offer on a cleared or tight lane now keep their own prior asking price as a floor instead of being pulled down to a volume-weighted lane average depressed by cheaper cost-plus or discount sellers.
- Sellers with leftover stock, partial sell-through, or an explicit discount/premium posture continue to follow clearing or posture anchors as before, so gluts still clear normally.
- Country-book remapping for domestic services now also carries over prior asking, offered, and sold lane keys cleanly across book-scope transitions.
