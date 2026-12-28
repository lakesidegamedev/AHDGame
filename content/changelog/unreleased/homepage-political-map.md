---
date: 2026-12-28
title: Homepage uses the political map
summary: The signed-out home page globe now uses the same political country colours, player and war border highlights, and legend as the world map.
tags: [world, landing, ui]
badges: [patch]
areas: [frontend]
---

## What changed

The static signed-out landing page was still drawing the old tier-coloured globe and tier key. It now shares the political map colours and border hierarchy with the world page and the signed-in landing: every nation gets its political colour, player countries carry the gold border, player countries at war carry the dashed red border, non-player countries at war carry the dashed orange border, and the hero key explains those states. The globe posters for 2027 were recaptured from the same renderer.
