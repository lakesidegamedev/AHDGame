---
date: 2026-12-28
title: General-only US presidential races accept candidates
summary: Entering a US presidential race that has no primary phase now succeeds until the race's filing close instead of returning a retryable conflict error.
tags: [politics]
badges: [patch]
areas: [backend]
---

US presidential races without a primary phase kept a stamped primary deadline, so the filing check rejected every entry with a conflict error even though the race was still open. Filing now follows the general-only window and stays open until the race closes.
