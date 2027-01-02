---
date: 2027-01-02
title: US government, legislation, taxes, metrics, and unified economy UI overhaul
summary: >-
  Decouples and enables the national tax suite with new federal and state
  revenue and expense streams, adds 35 balanced federal and state law families
  wired to live gameplay levers, connects minimum wages and metrics to the real
  economy, and unifies Economy, Metrics, Budget, and Laws screens with live bill
  search.
tags: [legislation, taxes, budget, metrics, economy, ui]
badges: [major]
areas: [fullstack, engine]
---

## Standalone national tax suite and richer budgets

- **Taxes separated from appropriations across all nations.** Excise, carbon,
  resource windfall, digital services, stamp duty, bank levy, estate, wealth,
  and tiered capital gains taxes can now be enabled independently of
  appropriations (`universalTaxesEnabled`), proposed directly as standalone tax
  bills in every national legislature (with a live-world migration to backfill
  the standalone tax bill definitions), and included in omnibus appropriations
  bills when appropriations are enabled. Existing live worlds keep the flag off
  until explicitly enabled, while newly seeded worlds opt in automatically.
- **New US state revenue and expense streams.** States can now legislate state
  excise and fuel taxes, resource severance taxes, and state estate taxes, with
  state capital gains broken out separately. Modern worlds open all 50 states
  on realistic state tax and spending profiles instead of identical flat rates,
  and state revenue refreshes as tax bases grow.
- **Clearer US 2027 federal budget.** The large federal "Other" spending bucket
  is broken out into Income Security, Veterans, Justice, Science and Energy,
  Housing and Agriculture, and Foreign Affairs while keeping total FY2026
  receipts and outlays unchanged. Formula grants no longer overflow out of
  Defense or Social Security.
- **Reconciled cash and ledger lines.** Bank levy collections debit chartered
  banks cleanly and flow once through federal revenue into treasury cash without
  double-crediting, stock trades assess stamp duty when enacted, automation
  levies reconcile inside total revenue, and household tax collection avoids
  double-charging corporate taxes and tariffs.

## Balanced legislation and 35 new law families

- **Genuine trade-offs across the political spectrum.** Law families now model
  two-sided trade-offs instead of rewarding only high-spending options.
  Pro-business and conservative laws deliver lower business compliance costs,
  cheaper factory expansion, lower energy costs, stronger crime deterrence,
  school-choice attainment gains, faster care access, housing supply growth,
  and lower sovereign borrowing spreads, while progressive and pro-worker laws
  deliver higher worker pay, stronger consumer demand, broader coverage, lower
  inequality, cleaner energy, and rehabilitation.
- **35 new federal and state law families (`L58` to `L92`) wired to live engines.**
  Legislators now have dedicated laws across labor relations and workweeks,
  paid family leave, workplace safety and gig rules, automation transition,
  permitting and zoning, civil liability, occupational licensing, AI and data
  governance, bank capital, deposit insurance and usury caps, central bank
  mandates, bankruptcy restructuring, hostile takeovers and M&A, foreign
  ownership screening, state enterprise governance, mining royalties, strategic
  mineral reserves, farm supports, raw-material export controls, PAC caps and
  lobbying limits, redistricting and voter registration, public broadcasting,
  conscription, arms exports, sanctions authority, prescription drug pricing,
  school vouchers, and controlled-substance excise licensing.
- **Working US state laws.** State legislatures can now genuinely cut existing
  state program spending, set state minimum wages and right-to-work rules, pass
  state redistricting laws, and see non-tax state laws update state budgets
  immediately. Federal mechanical laws and structural reforms are also restored
  in v2 worlds.

## Minimum wage and metrics wired into the real world

- **Federal and state minimum wages affect both sides of the economy.**
  Companies pay the higher of the federal or state wage floor, with smooth
  entry-tier wage compression across low- and mid-wage industries. Higher worker
  wages now pass through into household purchasing power and consumer goods
  demand instead of being clawed back by top-up formulas, while steep wage
  floors also weigh on corporate margins, hiring, and cost-push inflation.
- **Metrics move the economy.** Road quality drives state freight costs,
  healthcare coverage and housing costs shape household consumer demand, crime
  affects retail demand and margins, regulatory burden and energy security move
  corporate margins, disaster resilience protects v2 regions, military readiness
  and energy security register in approval, and state economic referendums read
  live macro metrics.

## Unified, plain-English UI

- **Consistent design across Economy, Metrics, Budget, and Laws.** Screens now
  share the calm theme-token palette, tabular figures, reconciled total rows,
  and "Why this moved" driver breakdowns established across Corporations,
  Commodities, and Banking.
- **Plain-English copy and searchable bill picker.** All 58 metric descriptions,
  policy pressure summaries, budget breakdowns, and bill proposal trade-offs
  have been rewritten in concise plain English, and the bill picker now supports
  instant keyword search and inline domain switching across all 92 law families.
