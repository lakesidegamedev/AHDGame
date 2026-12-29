---
date: 2026-12-29
title: Lighter game-state reads across API routes, commands, and turn helpers
summary: Seventy-eight additional routes, command handlers, and turn helpers now load only the small core game-state clock and preset fields instead of the full game-state document.
tags: [performance]
badges: [patch]
areas: [backend]
---

Most remaining callers that only need the current turn, year, starting year, or preset were reading the entire game-state document from the database.

- Fifteen additional API routes and seven shared API command handlers now call `getGameStateCore()`.
- Forty-nine domain command and query modules plus seven turn lifecycle helpers now call `getGameStateCore()`.
- Affected route and domain test mocks export `getGameStateCore` alongside `getGameState`.
