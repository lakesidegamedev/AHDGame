---
date: 2026-12-30
title: The turn checks its data before it starts
summary: A pre-turn data check reads the live records the funded market will value and stops the turn, naming the record, when one would break it.
tags: [mechanics]
badges: [patch]
areas: [backend]
---

Before its first step a turn now checks the live records the funded producer market will value. The first check stops the turn with a plain message naming the record when a central bank holds money for a country this world does not have, or when a currency has no observed exchange rate. The check runs before any step has written anything, so once the record is repaired the next attempt starts clean.
