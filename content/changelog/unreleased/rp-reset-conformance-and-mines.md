---
date: 2027-01-02
title: 2027 RP mode resets pass their opening checks and seed valid mining lines
summary: Condensed 2027 RP worlds now pass reset conformance and preflight checks, and single-region nations open extraction corporations on valid production lines instead of raw resource names.
tags: [economy, world]
badges: [patch]
areas: [backend]
---

Resets into the condensed 2027 RP map (20 active nations, 28 macro-regions) used to fail post-reset conformance and preflight checks because they compared against full-map region counts, demoted countries (`CA`, `PL`, `SE`), and 435-district House records. Opening extraction corporations in single-region RP countries also wrote raw resource names (such as `oil` or `coal`) where production recipe IDs belong, leaving mines on unknown production lines.

- Post-reset conformance (`runConformanceChecks`), country readiness reports, and US 2027 opening checks now adjust expectations for `regionMode: "rp"` and flag any seeded sector with an unknown production line.
- `preflight-2027.ts` accepts `--region-mode=full|rp` and auto-detects `regionMode: "rp"` in `fresh` mode so the 2027 reset preflight matches the 20 active RP nations.
- Single-region RP extraction seeding now rotates across valid ungated extraction strategies from `SECTOR_STRATEGIES.extraction` ranked by deposit-supported revenue.
