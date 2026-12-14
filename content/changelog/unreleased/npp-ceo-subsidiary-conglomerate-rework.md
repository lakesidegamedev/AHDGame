---
date: 2026-12-14
title: NPP CEO rework, subsidiary governance, executive stats, and free group supply transfers
summary: >-
  Reworked NPP CEO competence, merit-gated executive tiers, board governance,
  mandate KPI goals, and conglomerate management, alongside Ledger redesigns of
  the Subsidiary Direction and Supply Chain tabs with 100% free intra-group
  commodity transfers between formalized NPP subsidiaries and the parent.
tags: [corporations, economy, ui]
badges: [minor]
areas: [backend, frontend]
---

## What changed

- **Smarter NPP CEOs with merit-gated tiers (L1 to L10):** Higher-level NPP CEOs scale pricing responsiveness, proactive logistics headroom, M&A discipline, and shortage reinvestment. Reaching L8, L9, and L10 requires sustained peer-beating margins, tenure, and met mandate KPIs, paired with convex superstar pay demands and 48-turn candidate scouting reveals.
- **Governance, alignment, compensation tiers, and KPI goals:** Parent CEOs can set Austerity, Market, or Incentive pay tiers and attach 24- or 48-turn measurable KPI targets (margin, plant growth, dividends, or debt stability). Met goals accelerate executive growth and pay profit-capped bonuses; missed goals freeze the next raise and open for-cause removal. Dynamic CEO alignment affects overhead friction, review cadence, and pay demands, while board governance grades (A to F) govern L8+ hiring terms.
- **NPP CEO stats everywhere:** Inspect active operating effects, personality meters, multi-lane track records, and next-tier merit thresholds directly in the Group Executive modal and on `/politicians/npp/[id]`.
- **Free intra-group supply transfers (up to 100% rebate):** Group Supply Chain now supports 0% to 100% (free transfer, $0 net) rebates between formalized NPP subsidiaries and the parent corporation in both classic and funded-market worlds without distorting public market clearing prices (non-root player-run subsidiaries cap at 35%).
- **Redesigned Subsidiary Direction and Supply Chain tabs:** Rebuilt both tabs in the dense Ledger style with zero tag clutter, a centered responsive mandate modal, live reconciled supply deliveries above the fold, and compact dark receiving controls.

## Developer notes

- Added pure portable rules in `src/lib/corporations/rules/subsidiaryGovernance.ts`, `src/lib/corporations/rules/ceoCompetence.ts`, and `src/lib/corporations/groups/rules/fundedGroupSupply.ts` with full TS/Rust funded-market clearing parity and atomic `group_supply_rebate` closing transfers via `src/lib/turn/corporation/fundedGroupSupplyHost.ts`.
- Regenerated NPP decision and cadence golden fixtures (`nppDecisions.golden.json`, `strategyCadence.golden.json`) to reflect the new competence and alignment cadence rules.
- Refs #8850, #3939.
