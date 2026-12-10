---
date: 2026-12-10
title: Keep small state transport rounding residues from stopping turns
summary: Keeps leftover fractions below half a cent in the state transport wallet until they can be returned with a later balance.
tags: [economy, turns]
badges: [patch]
areas: [backend]
---

## What changed

- State transport refunds below half a native cent stay in the original wallet. Larger refunds still go through the cash ledger's normal precision checks.
