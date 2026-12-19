---
date: 2026-12-19
title: Fix double-counted demand on commodity charts and price books
summary: Commodity supply and demand charts, scarcity pricing, and turn market totals now count reserved plant input orders and their open-market fallback once, matching the commodity header.
tags: [economy, commodities, market]
badges: [patch]
areas: [backend, engine]
---

## What changed

When a company buys inputs through a subsidiary-group priority or bilateral contract alongside an open-market fallback, the chart and scarcity pricing previously added each leg separately. The commodity Supply & Demand chart, national scarcity pricing, and stored turn demand totals now use the same deduplicated first-choice demand shown in the commodity header.
