---
date: 2026-12-09
title: Tone down excessive accent colors across sector detail supply chain and panels
summary: >-
  Replaces heavy neon cyan, saturated green pills, rainbow commodity icons and
  full-card amber washes on the sector detail workspace with a calm, neutral
  financial-terminal palette where color is reserved for real warnings and
  signed totals.
tags: [corporations, ui]
badges: [patch]
areas: [frontend]
---

- Calmed `InputsOutputsPanel` ("What goes in, what comes out"): removed bright
  cyan (`sky-400`/`sky-500`) text and badges, replaced thick neon green and
  blue bars with thin muted progress bars, switched commodity monograms to
  uniform neutral chips, changed routine filled states to plain muted text,
  and replaced full-card yellow shortfall fills with a subtle left accent rule.
- Toned down `ShortageBadge`, `SiteModifiersDrawer` summary chips,
  `PricingPanel` mode badge, `MarketMoneyPanel` memo value,
  `ResourceCapacityPanel` available state, and `UnionBustingPanel` status and
  outcome cards so color is reserved for active warnings and signed P&L lines.
