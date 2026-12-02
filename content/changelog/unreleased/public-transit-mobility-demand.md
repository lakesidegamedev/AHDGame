---
date: 2026-12-01
title: Opt-in public transit and highway mobility demand
summary: >-
  Added an opt-in mobility demand stage that ties household and government
  transport spending to each region's transit and highway networks while
  keeping state transport orders funded strictly from state and regional
  budgets.
tags: [economy, market]
badges: [minor]
areas: [engine]
---

## What changed

- Added an opt-in `producerPublicTransitStage` switch (off by default) that shifts regional household demand between public transit (`freight`) and private vehicles (`vehicles`) based on built transit/highway metrics, enacted transport laws, and income mix.
- Reallocated the mobility slice of federal infrastructure spending zero-sum across regional transit and highways, and routed enacted state transport spending onto per-state public wallets funded strictly from each state's canonical regional or state budget cash without drawing federal cash or minting money.
- Deferred lower-priority transit freight clearing behind higher-priority factory freight orders, including factories whose priority orders are deferred under market-first or sell-outside-first supply policies.
