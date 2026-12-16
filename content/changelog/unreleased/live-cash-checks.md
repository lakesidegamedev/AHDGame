---
date: 2026-12-16
title: Reduce repeated calculations in cash transfers
summary: Cash transfers now reuse the new balance when checking for rounding errors and overflow. Each transfer still checks the live balance before applying the change.
tags: [economy]
badges: [patch]
areas: [engine, backend]
---
