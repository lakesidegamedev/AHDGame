---
date: 2026-12-15
title: "Smarter NPP corporation placement, pricing, dividends and strategy reopening"
summary: >-
  NPP and Autopilot corporations now spread same-turn foundings across states
  and avoid crowded markets, adjust prices faster in severe gluts and extreme
  shortages while defending unprofitable healthy-demand sites, retain dividends
  when cash-starved for expansion, and graduate out of harvest/defend when
  strong market headroom reopens.
tags: [corporations, economy, market]
areas: [engine]
badges: [minor]
---

- **Anti-stampede and crowding-aware founding**: `PlacementSignals` now tracks `inPassFoundingsByCell` (updated in `markMarketsActive`) and existing `competitorCountOf` per state-sector cell, applying `1 / (1 + inPassCount * 2)` and `1 / (1 + 0.15 * rivals)` scaling in `findBestMarketCandidate` so national-demand cohorts spread across underserved states instead of piling into the first tied state in a single turn.
- **Faster glut clearance and margin defense**: `decideNppSectorPricing` doubles the downward price step (up to `-0.04`) and exits `costPlus` when `soldShare < 0.40`, engages `costPlus` and lifts negative posture when `marginPct < 0 && soldShare >= 0.85`, and steps up `1.5x` faster in extreme shortages (`soldShare >= 0.98 && outputShortageScore >= 1.5`).
- **Cash-disciplined dividend retention**: `makeNppCorpDecision` drops discretionary `dividendRate` down to any parent dividend floor (`0` for independent firms) whenever the corporation is requesting shortage credit or blocked from expanding by the cash floor.
- **Reopening from `harvest` / `defend`**: `advanceStrategy` graduates corporations out of `harvest` or `defend` back to `expand` once debt dominance and chronic low fill are clear, real market headroom is available, and margin is at least `18%`.
- **State-level wage & input pricing signals**: `pushNppWageUpdates` and `decideNppSectorPricing` input pressure now read state-level price ratios (`statePriceRatioOf`) with country fallback instead of blending across the whole country.
- **Fill-aware marketing & R&D allocation**: profitable sold-out firms (`>= 96%` average fill) trim marketing by 30% and redirect half of the savings into R&D; profitable partially under-filled firms (`55%` to `85%` fill) boost marketing by 20%.
- **Value-trap filtering in secondary-market M&A**: `selectNppListedSectorPurchase` skips saturated cells and deeply loss-making listings (`profitMargin < -15` without shortage demand) and weights candidates by shortage score.
