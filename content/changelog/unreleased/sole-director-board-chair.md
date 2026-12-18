---
date: 2026-12-18
title: Sole director confirmed as board chair at the next turn
summary: When a company has only one seated director, their vote for board chair now confirms them as chair at the next turn instead of waiting six turns, so a sole owner can reach the Director desk and set the CEO salary.
tags: [corporations, governance, board]
badges: [minor]
areas: [backend, frontend, engine]
---

## What changed

When only one board seat is filled, the seated director's vote for a seat is uncontested. The chair vote resolves at the next turn instead of staying open for the minimum six turns, and a chair who steps down or a term that ends without a vote still clears the seat as before.

The Board tab explains the uncontested vote, and the CEO Office salary note tells a sole seated director their vote confirms them as chair at the next turn.

## Developer notes

`chairVoteMinTurns` in `src/lib/corporations/board/voteRules.ts` returns one turn when the only seated director has voted for their own seat, and `BOARD_VOTE_MIN_TURNS` otherwise. The turn resolver (`boardTurn.ts`) and the board board tab's countdown both read it.
