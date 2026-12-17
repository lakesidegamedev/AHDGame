---
date: 2026-12-17
title: Count household deposits once after a retry
summary: A retried bank transaction could count a deposit twice in the state total even though the wallet paid once. The game now counts only committed transfers and records their ledger entries together.
tags: [economy]
badges: [patch]
areas: [engine, backend]
---
