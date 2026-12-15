---
date: 2026-12-15
title: Board chair gets a half-term and the Director desk is chair-only
summary: Board chairs are now elected by seated directors for half a director term, and the Director desk on the Board of Directors view is reserved for the sitting chair.
tags: [corporations, governance]
badges: [minor]
areas: [fullstack]
---

## Developer notes

- Add `BOARD_CHAIR_TERM_TURNS` (half `BOARD_TERM_TURNS`) and store `boardChairTermStartTurn`, `boardChairTermEndTurn` and `boardChairVotes` on corporations; seated directors vote through `elect_chair` and `processBoardTurn` resolves the ballot at turn end.
- Restrict the Director desk tab and its board actions to the sitting chair, and move the chair election onto the Seats tab.
