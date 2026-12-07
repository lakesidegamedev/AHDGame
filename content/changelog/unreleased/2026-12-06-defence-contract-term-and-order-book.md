---
date: 2026-12-06
title: Defence contracts take ten turns and old orders fold away
summary: >-
  A board order now delivers at most a tenth of its lots a turn, so every contract takes at
  least ten turns even at the largest plant. A smaller supplier producing 100 lots a turn can
  fill the same order, because the largest plant can no longer finish it in a single turn. The
  corporation order book hides completed and failed contracts behind a button and scrolls
  inside the panel instead of growing the page.
tags: [military, balance, frontend]
badges: [minor]
areas: [frontend, backend]
---

## What changed

- `src/lib/military/defenceLotEconomics.ts`: added `MIN_BOARD_ORDER_TURNS` and a per-turn lots cap for board orders.
- `src/lib/turn/defenceDeliveryTurn.ts`: board orders deliver at most one tenth of their order a turn.
- `src/lib/military/procurementBoard/rules.ts`: every posted order now has a deadline of at least ten turns.
- `src/components/corporation/DefenceContractsTab.tsx`: the order book scrolls and hides completed and failed contracts behind a button; the earnings ledger scrolls too.
- `src/lib/db/types/defenceContract.ts`: added a carry reason explaining when the minimum term is holding lots back.

## Why

A unit of equipment is 500 lots, so a large plant could finish a posted order in a fraction of a turn and leave smaller suppliers with nothing. Spreading every board order over at least ten turns lets a supplier producing 100 lots a turn compete for the same posting. The order book also listed every finished contract inline, which turned the panel into an endless scroll.
