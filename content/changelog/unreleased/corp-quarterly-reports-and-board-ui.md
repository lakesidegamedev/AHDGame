---
date: 2026-12-11
title: Cleaner quarterly reports and corporate governance views
summary: Quarterly reports now sit full width on Overview with per-turn flow units, cadence timing, non-duplicating full statements, and carry-forward manual publishing. The Governance tab uses a compact four-column ledger, fixes committee, observer, and audit risk displays, and streamlines recall and observer actions.
tags: [corporations, governance, ui]
badges: [minor]
areas: [frontend, backend]
---

## Developer notes

- Expose `nextAutoReportTurn` and `autoReportDue` from `GET /api/corporations/[id]/quarterly-reports` using the shared cadence helper, and expose `poisonPillActive` and `goldenParachuteEnabled` from `GET /api/corporations/[id]/board`.
- Omit untouched blank numeric fields in manual quarterly report submissions so server-side carry-forward works while preserving explicit zeroes.
- Align board committee (`committee`), observer (`ownershipPct`), audit risk (`medium`), and clean audit finding displays with the backend API contract, and select eligible 5%+ shareholders directly when appointing board observers.
