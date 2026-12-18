---
date: 2026-12-18
title: Board votes settle on the next turn once every seated director has voted
summary: Board votes that count seated directors now settle on the next turn once every seated director has voted, instead of waiting six turns, covering agenda items, the chair vote and CEO appointment votes.
tags: [corporations, governance, board]
badges: [minor]
areas: [backend, frontend, engine]
---

## What changed

Board votes that count seated directors now settle on the next turn once every seated director has voted. This covers board agenda items such as dividend changes and CEO confidence votes, the chair election and CEO appointment votes. Until every seated director votes, the six-turn minimum still applies. Shareholder votes, including board seat elections, director removal votes and voting structure class consent, keep their existing windows.

The Board tab countdowns for agenda items, chair votes and CEO appointment votes now show the shortened window. The Board tab help copy and vote messages explain the rule.

## Developer notes

`boardVoteMinTurns` and `boardVoteUncontested` in `src/lib/corporations/board/voteRules.ts` return one turn when every seated director has voted and the six-turn window otherwise. `chairVoteMinTurns` uses the same rule for valid chair ballots. `boardTurn.ts`, the board API route and the CEO vote route apply it to agenda items, chair votes and CEO appointment votes.
