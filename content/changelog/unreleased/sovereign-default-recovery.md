---
date: 2026-12-10
title: Keep sovereign default penalties in effect through recovery
summary: Debt write-downs no longer restore a country's credit rating during recovery, and company statements show the domestic default and foreign spillover effects.
tags: [bonds, treasury, corporations]
badges: [patch]
areas: [engine]
---

## What changed

- Keep a repudiating sovereign at CCC during recovery and cap a restructuring sovereign's rating at B.
- Apply the company revenue effect to settled sales and taper the effect for the full 24 turns after its initial 48 turns.
- Block new scheduled sovereign offers during the market lockout.
