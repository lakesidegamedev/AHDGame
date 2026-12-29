---
date: 2026-12-29
title: Lighter game clock reads across API routes
summary: Over 40 API routes now read only the world clock fields they need instead of loading the full game state document.
tags: [performance]
badges: [patch]
areas: [backend]
---

API endpoints that only need the current turn, year, starting year, or preset now use projected core game state reads (`getGameStateCore` for mutations and `getCachedGameStateCore` for reads) instead of fetching and decoding the full `gameState` document on every request. The defence contract accept route also reuses its single game state read across both eligibility checks.
