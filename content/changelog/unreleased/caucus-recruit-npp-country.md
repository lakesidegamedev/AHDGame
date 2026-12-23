---
date: 2026-12-23
title: Caucus NPP recruit picker lists only active politicians from its own country
summary: The caucus Recruit NPP listing now filters by the caucus country and hides retired politicians, so same-numbered parties in other countries no longer appear.
tags: [parties, caucuses]
badges: [patch]
areas: [backend]
---

Scopes the GET recruitable-NPP query in `caucuses/[slug]/members` to the caucus's `countryId` and `retiredAt: null`. Previously every NPP with the same party sequentialId in any country was returned, and retired politicians bypassed the relationship gate to appear as recruitable with zero relationship.
