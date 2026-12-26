---
date: 2026-12-26
title: Pension support-loss guard, Service Funding view, and size-weighted sprawl
summary: Adds the pensionSupportGuardEnabled safeguard, single-applied appropriations and shutdown duration tracking behind politicalEconomyV2Enabled, the Service Funding budget panel in six locales, and size-weighted sprawl behind sprawlSizeWeightedEnabled.
tags: [economy, budget, corporations]
badges: [minor]
areas: [fullstack, backend]
---

## What changed

- Added the `pensionSupportGuardEnabled` safeguard (enabled by default for new worlds) so automatic household spending-support reductions from private pension payouts never leave low-tax households worse off than before receiving their pension.
- Added opt-in `politicalEconomyV2Enabled` and `sprawlSizeWeightedEnabled` configuration switches (both default `false`, leaving `retailV2Enabled` `false`).
- Applied legislative appropriations once per category via `effectiveByCategory` when `politicalEconomyV2Enabled` is active, tracked consecutive shutdown/lapse duration safely across turns in approval snapshots, and added the Service Funding panel to the national budget page comparing annual plan against currently allowed spending across all six UI locales.
- Added size-weighted sprawl scoring (`effectiveSprawlSectorWeight`, minimum `0.20` slot per site) gated behind `sprawlSizeWeightedEnabled` so small-region corporate sites no longer carry the same sprawl burden as core mega-sites.
