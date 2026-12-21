---
date: 2026-12-21
title: Antitrust orders reach sites held by a subsidiary
summary: List, abandon and spin off actions on a standing divestiture order now act on sites held by any company in the controlled group, not only sites owned directly by the company carrying the order.
tags: [corporations, antitrust]
badges: [patch]
areas: [backend]
---

## Developer notes

- `complyWithAntitrustOrder` measures the controlled group with `controlledGroupIds` (the same voting-power control rule the merger-review and breakup sweeps use) and selects eligible sites across that group. Previously an order on a parent whose share sat in a subsidiary returned 409 and could not be discharged from the notices panel.
