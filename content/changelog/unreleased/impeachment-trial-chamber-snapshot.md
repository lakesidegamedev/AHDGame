---
date: 2026-12-26
title: Impeachment trials are decided by the chamber that voted
summary: Freezes each impeachment stage's chamber roster when voting opens, so an election that re-seats the chamber on the same turn the window closes can no longer drop cast ballots or re-weight them and acquit a governor who was convicted.
tags: [politics, congress]
badges: [patch]
areas: [backend]
---

An impeachment trial now tallies its ballots against the chamber that sat when that stage opened (filed, or the House-to-Senate advance) instead of the live roster at resolution. Previously a state senate election resolving in the same turn the voting window closed dropped the departed members' votes and re-weighted the survivors, so a 22-9 conviction vote could resolve as an acquittal. The case also carries the frozen chamber's seat count, so the "votes needed" bar shown while voting stays in step with the verdict. Legacy open cases without a stored roster fall back to the live chamber.
