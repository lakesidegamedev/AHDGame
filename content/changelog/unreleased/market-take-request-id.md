---
date: 2026-12-13
title: Taking an offer from the Market page starts the agreement
summary: Taking a supply offer from the Market page now starts the agreement instead of failing with a required-value-missing error.
tags: [supply-agreements, market]
badges: [patch]
areas: [frontend]
---

## Developer notes

- `SupplyOfferRow.take()` posted `{ listingId, volume }` only, so `supplyListingTakeSchema` refused every market-page take with "expected string, received undefined" for `requestId` before any listing or agreement write.
- The row now posts through the shared `useIdempotentRequest` helper, which adds a uuid `requestId` cached per request signature: a retry after a lost reply replays the recorded command rather than taking the offer twice. A 4xx other than 409 drops the id so a corrected request gets a fresh one.
- `useSavingsRequest` delegates to the same helper, so the savings screens and the market rows cannot drift apart again.
- Regression test asserts the market row's POST body carries `requestId` and reuses it after a 503.
