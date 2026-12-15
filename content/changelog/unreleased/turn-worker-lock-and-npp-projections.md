---
date: 2026-12-15
title: Keep queued turns safe during worker restarts
summary: >-
  Admin turn requests stay queued when another turn holds the processing lock.
  Turns load less data when checking the sponsors of queued governor bills.
tags: [turns, governor, performance]
badges: [patch]
areas: [backend, engine]
---

## What changed

- Turn workers preserve live requests during overlapping starts and keep completed progress when a batch has to wait for the turn lock.
- Governor bill processing loads only the sponsor eligibility and seat weight fields it uses.
