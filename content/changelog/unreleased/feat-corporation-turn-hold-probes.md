---
date: 2026-12-22
title: Add corporationTurn write probes to hold-release preview
summary: Adds collection probes for corporationTurn bankMoneyMoves, corporationTurnJournal headers, and corporate financialTxLog rows so release-hold previews report concrete writes even when the action audit log is disabled.
tags: [turns, admin, reliability]
badges: [patch]
areas: [engine]
---

## What changed

- Added explicit `corporationTurn` probes to [`src/lib/turn/holdPreview.ts`](src/lib/turn/holdPreview.ts) covering `bankMoneyMoves` settlement/tax/advertising/producer kinds, `corporationTurnJournal` headers, and corporate `financialTxLog` types.
- Added unit and in-memory world-scoping tests verifying concurrent loan records and prior-world rows are excluded.
