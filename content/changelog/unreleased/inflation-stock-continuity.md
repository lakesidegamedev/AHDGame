---
date: 2026-12-14
title: Keep parked treasury cash out of inflation
summary: >-
  Moving existing treasury balances or receiving unspent aid no longer looks like a burst of money creation. The central bank outlook now accounts for the time it takes interest rates to work and for past money changes rolling out of the comparison.
tags: [economy, central-bank, inflation]
badges: [patch]
areas: [engine, frontend]
---

## What changed

- M2 still includes government cash. The growth measure used for inflation excludes that cash on both dates and averages up to four readings.
- The outlook starts from the latest settled money data. The drivers panel explains how to interpret pressure, smoothing and the change expected next turn.
- The central bank header correctly identifies runaway inflation.
