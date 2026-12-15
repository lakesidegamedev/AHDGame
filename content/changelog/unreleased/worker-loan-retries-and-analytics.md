---
date: 2026-12-15
title: Safer loan repayment retries and turn worker startup
summary: Retrying a loan repayment after a lost response returns the original payment when the request uses the same intent key.
tags: [banking, turns, operations]
badges: [patch]
areas: [fullstack]
---

- Both repayment screens reuse the same request key when retrying the same payment.
- The dedicated turn worker checks hosted mode before connecting to MongoDB.
- Server analytics caps its event buffers and shares a time limit across overlapping flush calls.
