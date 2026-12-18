---
date: 2026-12-18
title: PAC contributions no longer fail after the first one
summary: Contributions to political groups, targeted ads and bill sway offers without an idempotency key no longer collide on the ledger's unique key, so every later request succeeds.
tags: [pacs, contributions, bugfix]
badges: [patch]
areas: [backend]
---

## What changed

PAC contributions, targeted ad purchases and sway offers that arrive without an `Idempotency-Key` header no longer store a null idempotency key. Previously the first such ledger entry took the sparse unique index's single null slot and every later one was rejected with an internal error, so contributions failed for everyone after the first. Absent keys are now left off the document entirely.
