---
date: 2026-12-13
title: Report central-bank decisions to the country Discord channel
summary: >-
  Prime rate changes resolved by a committee, a declared exchange-rate regime and a new or adjusted intervention band now post to the country channel instead of landing only in the audit log.
tags: [discord, central-bank]
badges: [patch]
areas: [backend]
---

## What changed

- A rate change resolved by a meeting posts to the country game webhook, and to every member of a shared central bank, from both the ballot path and the turn phase.
- Declaring an exchange-rate regime posts an announce card: the old regime, the new one, capital controls and any peg target.
- Setting, adjusting or cancelling an intervention band posts the band the desk will defend. Individual trades stay unpublished, so the desk cannot be front-run.
- All three use the existing embed builders in `src/lib/centralBankWebhook.ts`, so a committee move and a chair's manual move read the same.
