---
date: 2026-12-08
title: Reduce turn snapshot database work
summary: Turn reporting reads less data and batches money supply snapshots while preserving recorded totals.
tags: [performance, snapshots]
badges: [patch]
areas: [engine]
---

## What changed

- Money supply snapshots share one prior-history read and one ordered bulk write, preserving shared-currency bank metadata and reconciliation totals.
- Approval snapshots project only the macro, political and district fields their scorers read.
- Stock exchange snapshots fetch earliest history only for corporations missing a comparison point and index parent names in memory.
- Wealth snapshots restrict tax liabilities to eligible characters. Larger cursor batches reduce follow-up reads for wealth, exchange sectors, approval inputs and metric history.
