---
date: 2026-12-10
title: Pricing discounts and sector utilization now follow your settings accurately
summary: Explicit Market pricing postures (-20% to +20%) are no longer overridden by stale automatic ask brackets, and sector run-share planning now scales sales against each plant's actual full-run output instead of penalizing sub-1.0 productivity sectors or keeping overdrive sectors pinned at 100% during a surplus.
tags: [corporations, economy]
badges: [patch]
areas: [backend]
---

## Developer notes

- Restrict `bracketAsk` in `buildProducerInputOrders` to pure automatic quotes (`targetMarkup === 0`) so non-zero market postures apply their discount or premium immediately and clear stale bracket memory.
- Normalize `outputResponseRules` run-share calculations (`planRecoveryRunShare`, `demandPlanRunShare`, `planBaseRunShare`, `runSignals`, `nextRunShare`, `pacedRunShare`) against `plannedUnits / plannedRunShare` when a coherent uncut plan is recorded, and carry scaled `plannedUnits` through `jointRunRules.lineSlices`.
