---
date: 2026-12-15
title: Integrate Political Economy V2 across laws, appropriations, Retail V2, and state budgets
summary: Wire government laws, appropriations, state budgets, subsidies, and Retail V2 together behind an opt-in reset flag alongside targeted fiscal and accounting fixes.
tags: [economy, politics, legislation, retail, budgets]
badges: [minor]
areas: [backend, engine]
---

## Developer notes

- Add opt-in `gameConfig.politicalEconomyV2Enabled` flag (default `false` in fresh-world defaults) for the new policy rules. The accounting corrections below also apply with this flag off.
- When enabled, households plan purchases using estimated after-tax wages. At market close, they pay income tax and their share of payroll tax on actual wages, up to their remaining cash. Federal and state budgets account for the money received once, including on a retry.
- With the new rules enabled, households receive last turn’s paid private pensions through the normal transfer. Each payment uses the pension fund’s settled receipt in the same world. Spending support can also change when household income changes.
- Add rules under `src/lib/politicalEconomy/rules/` covering household tax withholding incidence, statutory law funding effectiveness, subsidy GDP caps and utilization conditioning, Retail V2 policy bridges, state debt spreads and borrowing ceilings, and political accountability modifiers.
- Wire federal and state appropriations (`effectiveByCategory`), household demand estimates after tax, subsidy GDP caps, state tax-base GDP scaling, and risk-priced state borrowing limits behind `politicalEconomyV2Enabled`.
- Estimate retail sales tax and excise charges in the stock preview. Preview figures do not post receipts to either government budget. Connect safety-linked shrinkage, infrastructure-linked logistics capacity, competition-law conglomerate scope policy, and consumer affordability telemetry into Retail V2 and the metric engine (`costOfLiving`, institutional TFP).
- Add population-weighted national approval benchmarks, shutdown/tax-burden/retail-stress approval modifiers, stronger real-income election salience, and three gated emergent Crisis V2 detectors (`emergent-service-lapse`, `emergent-consumer-shortage`, `emergent-fiscal-crisis`).
- Fix unconditional accounting bugs: respect `plannedOnly` in `governmentBuysCommodity`, preserve already-collected universal tax receipts at 0% rate, filter national law revenue by era activity, emit pre-appropriations `regionalBudgets` spending when no state budget row exists, and preserve US state `sectorSubsidies` across fiscal-year recomputes.
