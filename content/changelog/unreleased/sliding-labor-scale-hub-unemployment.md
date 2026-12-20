---
date: 2026-12-20
title: Stop capital-intensive states from shedding background jobs into unemployment
summary: Regional labor balancing now anchors background job release to actual corporate hiring with a bounded hot-market lead, ending phantom unemployment spikes in industrial and agricultural hub states.
tags: [economy, labor]
badges: [patch]
areas: [backend]
---

## What changed

- Bounded the sliding labor scale's `econScale` lead ahead of observed corporate employment so states hosting high-revenue, capital-intensive plants no longer shed most of their background workforce when corporations do not demand those headcounts.
- Made background job reabsorption symmetric with background release when sliding labor scaling is active so regions already pushed into elevated unemployment recover smoothly toward structural rates while preserving layoff sensitivity.
