---
date: 2026-12-04
title: Extraction rebalance and econ-scale deposits and labor
summary: Adds an opt-in 24-turn extraction rebalance with econ-scaled deposits, sliding corporate labor pools, geology-scaled prospecting, and daily unit labels.
tags: [economy, market, extraction, labour]
badges: [minor]
areas: [engine, fullstack]
---

Admins can now toggle the 24-turn extraction and econ-scale rebalance from Market Settings. When enabled, raw extractable input demand and extraction operating capacity phase down together over 24 turns while preserving factory margins, removing raw iron and coal double-counting from construction and government procurement, and fading out extraction output scale. State resource deposits and corporate labor pools scale automatically with modeled economy size with bounded hot and cold market adjustments, while prospecting gains scale with remaining geological potential. Sector and commodity capacity panels now display daily (24-turn) units consistently and show geology-scaled survey yield previews.
