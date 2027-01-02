---
date: 2027-01-02
title: Parents can fund subsidiaries automatically
summary: >-
  Parent corporations can now send money to a subsidiary automatically each
  turn: a fixed amount, a share of the parent's profit, or a top-up that
  keeps a subsidiary out of debt. Automatic funding never pushes the parent
  below zero cash.
tags: [corporations, economy]
badges: [minor]
areas: [fullstack]
---

## What changed

- Parent chief executives can set an automatic funding rule on each
  subsidiary they control: a fixed amount per turn, a percentage of the
  parent's profit for the turn, or both with a keep-out-of-debt top-up that
  covers a subsidiary ending the turn with negative cash.
- Transfers run once per turn at the end of the corporation turn, move
  through the same journalled cash plumbing as a manual capital injection,
  and appear in the financial transaction log for both corporations.
- A rule is capped by the parent's available cash, so automatic funding can
  never push the parent into debt, and it stops applying automatically when
  the parent no longer controls the subsidiary.
