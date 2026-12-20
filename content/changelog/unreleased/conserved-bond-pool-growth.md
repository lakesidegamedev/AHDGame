---
date: 2026-12-19
title: Bond market pools scale with broad money
summary: Currency bond market pools now target 10% of M2 via conserved two-way transfers from external deposits, and the corporate bond issuance panel shows both total pool cash and your single-issue upfront limit.
tags: [economy, bonds, corporations]
badges: [minor]
areas: [backend, frontend, engine]
---

## What changed

- **M2-scaled bond market depth:** When enabled via the new `Bond pool deposit allocation` feature gate (on by default for fresh worlds, opt-in for existing worlds), each currency's bond market pool targets 10% of current M2 and draws conserved allocations from same-currency external deposits when short, returning excess sweeps symmetrically without minting or destroying broad money.
- **Clearer bond issuance quotes:** The corporate Bonds tab now displays both total cash held in the currency's bond market pool and the maximum single-issue upfront commitment at your credit rating (capped at 20% of pool liquidity cash).
