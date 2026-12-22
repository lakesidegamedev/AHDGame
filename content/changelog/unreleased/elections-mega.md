---
date: 2026-12-21
title: Overhaul general election switching, targeted ads, and governing accountability tie-ins
summary: >-
  Removes approval-driven turnout caps and inflated party-switching biases,
  strengthens base-focused targeted ads with fast 6-turn decay, and wires
  live economic, war, sovereign debt, cabinet, union, redistricting, and
  roll-call voting accountability directly into active general elections.
tags: [elections, balance]
badges: [minor]
areas: [engine, fullstack]
---

## What changed

- Removed dead Money persuasion wiring, Support delta switching, and single-median policy switching from cross-party persuasion, leaving Support strictly on candidate vote mood (`0.6x` to `1.4x`) and ideological choice on demographic cell alignment.
- Removed Registration double-counting (`regResistanceMultiplier`) from nominal vote weights so Registration strictly governs persuasion resistance (`5%` to `20%` peelable fraction).
- Stopped government approval from scaling total election turnout (`approvalVoteMultiplier`) and scaled projected window totals proportionally under the registered-voter ceiling so early turns never zero out the final 4 closing turns.
- Increased targeted ad weight ceiling to `40%` (`AD_BONUS_CAP = 0.4`) with an aligned base-voter turnout lift up to `+6` points and fast `6`-turn decay (`AD_HALF_LIFE = 6`).
- Added live accountability tie-ins for state Governor and Parliamentary lower-chamber economic referendums (including cost of living above `105`), US midterm opposition backlash (`+7%`), war weariness, sovereign default and IMF bailout penalties, acting/rejected cabinet nominations and impeachments, unfair congressional district backlash, union/strike working-class turnout and pro-labour appeal, and up to `45%` roll-call legislative voting record weighting for incumbents.
- Added spatial clone de-crowding (`IDEOLOGY_SPLIT_BANDWIDTH = 0.62`) in vote splitting so flooding one ideological wing with near-identical parties splits voters within that wing instead of inflating their coalition at the expense of distinct wings.
- Clarified the Momentum Map legends and layer descriptions to state that bars show Campaign Support vs the `50` neutral baseline rather than projected vote share or polling.
