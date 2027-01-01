---
date: 2027-01-01
title: Logistics screens now say when more spending stops helping
summary: >-
  The operations and budget rows now tell you when every logistics benefit is
  already maxed, so heavy spending past that point stops looking like growth.
tags: [corporations]
badges: [patch]
areas: [frontend]
---

Every logistics benefit, from the sector headroom before sprawl charges to the
shipping discount, stops improving once Logistics and Operations strength reaches 200. The overview operations row and the CEO budget row now say so: at or past
200 they read that benefits are maxed, and below it they note that benefits
improve up to strength 200. Past the cap, extra budget only offsets the natural
5% per-turn decay.
