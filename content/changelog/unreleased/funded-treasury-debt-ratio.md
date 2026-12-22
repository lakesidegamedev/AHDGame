---
date: 2026-12-22
title: Debt-to-GDP ignores the legacy treasury balance on funded-cash worlds
summary: Countries using the funded treasury cash ledger now report debt-to-GDP from outstanding bonds only, so a stale signed fiscal position no longer shows phantom sovereign debt or downgrades their credit rating.
tags: [economy, bonds]
badges: [patch]
areas: [backend]
---

## What changed

On treasury-cash worlds the legacy signed treasury balance is bookkeeping only and real cash lives in the treasury ledger. The sovereign debt ratio, credit rating and interest terms now count only outstanding bond principal there, matching the debt tile tooltip.
