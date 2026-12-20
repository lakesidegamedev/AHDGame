---
date: 2026-12-20
title: Keep tariffed markets on the fast clearing path
summary: Turns on a world with import tariffs clear through the same fast market engine as worlds without them, so hourly turns finish on time again.
tags: [economy, markets]
badges: [patch]
areas: [backend, engine]
---

## Developer notes

- The landed-price gate (`landedPriceOrderGate`) still restricts each order's offers before packing, and the Rust kernel honours `eligibleOfferIds`. Landed-price tier ordering in the pure-JS clearing remains for `AHD_RUST_PRODUCER_MARKET=off`; the live Rust kernel orders by posted price after the gate.
