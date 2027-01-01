---
date: 2027-01-01
title: Treasury cash settlements complete every turn again
summary: >-
  The shadow ledger lookup mixed country codes with currency codes, which
  stopped the turn's treasury cash settlement on worlds with the ledger on.
tags: [economy, treasury]
badges: [patch]
areas: [engine]
---

On worlds with the shadow ledger enabled, the treasury cash settlement could
fail with a missing exchange rate for USD as soon as a treasury's cash moved.
It now reads each rate by its currency code, so the settlement finishes and the
ledger entries are written.
