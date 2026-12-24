---
date: 2026-12-24
title: Producer market settlement tolerates per-account cash rounding in its total check
summary: The producer market's opening-to-closing cash check now allows the same per-account rounding tolerance the settlement keeps for each account, and reports the opening, closing and drift figures when it still fails.
tags: [economy, turns]
badges: [patch]
areas: [backend]
---

## What changed

The producer market compares the summed closing account cash against the opening snapshot. Each account's closing balance is already checked against its own cash change within the settlement's rounding tolerance, but the total check used a single bound (1e-7, or a trillionth of the total) that is tighter than the sum of those per-account tolerances. A turn whose accounts were each inside tolerance could therefore stop on the total check with no detail about the difference.

The total check now allows the sum of the per-account tolerances, rejects accounts that appear on only one side of the snapshot, and names the opening total, closing total, drift and any unmatched accounts when it fails. A real mismatch is still caught per account by the closing snapshot check, which names the account.
