---
date: 2026-12-08
title: Reduce nomination and investor ranking turn work
summary: Nomination voting and resolution share database reads and batch writes, while investor rankings skip corporations without shareholders.
tags: [performance, nominations, rankings]
badges: [patch]
areas: [engine]
---

- Batch cabinet, FOMC and Supreme Court catch-up voting and reuse chamber seat maps when resolving multiple nominations.
- Skip voting preloads when no nominations need catch-up votes, project nomination party and eligibility reads, and batch FOMC seat updates and court confirmations.
- Limit Supreme Court renomination history to deadlines still inside the cooldown window.
- Exclude corporations without shareholders from investor ranking reads while preserving portfolio values and ranking order.
