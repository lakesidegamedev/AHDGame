---
date: 2026-12-21
title: Stabilize market clearing and damp turn-to-turn corporate price swings
summary: Damps auto-ask, shortage-ask, reference-price, posture-anchor, output-response, and funded price-drift steps while restoring a moderate background liquidity buffer so sectors stop overshooting the elastic demand curve and collapsing sell-through.
tags: [economy, corporations, markets]
badges: [patch]
areas: [backend]
---

Following the economy overhaul, combining elastic upward household demand with doubled and tripled per-turn ask, reference-price, and output-cut steps caused sectors to overshoot buyer price limits and swing sharply in sell-through from turn to turn. This change damps per-turn ask, price-drift, and output-cut step sizes and raises the background liquidity cushion from 2% to 6% so markets adjust smoothly without cobweb whiplash.
