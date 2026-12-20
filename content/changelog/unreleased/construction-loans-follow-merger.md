---
date: 2026-12-19
title: Construction and defaulted loans follow a merger
summary: Merging corporations no longer stalls on construction loans. The loan and its site move to the acquiring corporation, and defaulted subsidiary loans move with the merger instead of blocking it forever.
tags: [mergers, banking, construction]
badges: [patch]
areas: [backend]
---

## What changed

Construction loans no longer block a merger or acquisition. When a site with a construction loan is folded into a site the acquiring corporation already runs in that market, the construction loan and its build move across to the surviving site under the new owner.

Subsidiary merges also no longer stop permanently when a corporation has defaulted bank loans. Defaulted loans are assumed by the acquiring corporation alongside current and arrears loans. A merger only waits when a construction claim is actively being funded, sold or refunded, when both merged sites carry construction loans, or when the loan currency differs from the new owner's.
