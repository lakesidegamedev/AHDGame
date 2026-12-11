---
title: Staggered FOMC terms, Senate confirmation voting, and caretaker NPP central bank chairs
date: 2026-12-10
badges: [minor]
areas: [fullstack]
tags: [central-bank, fomc, congress, governance]
summary: Staggered FOMC governor expiries, opened pre-expiry renewal nominations, added Senate confirmation voting for Fed Chair and FOMC nominees, and added automatic caretaker NPP chairs when seats remain unfilled.
---

- Staggered FOMC term expiries when seats are filled so governors appointed together no longer expire on the same turn.
- Opened pre-expiry renewal nominations for both the Federal Reserve Chair and FOMC Governors within 48 turns of term expiry (including re-nominating the sitting incumbent), queueing confirmed successors to take office seamlessly when the current term ends.
- Added full Senate confirmation voting and roll-call breakdowns for Federal Reserve Chair and FOMC Governor nominations at `/congress/nominations/[id]?kind=fomc`, fixed Senate list links and active-character lookups, and added open Fed confirmations to Senators' Due Soon sidebar alerts.
- Added automatic caretaker NPP appointments for unfilled Federal Reserve seats (after a 6-turn vacancy grace window with no pending nomination) and unfilled non-US central banks when NPP autonomy is enabled, while keeping caretaker seats open for executive replacement at any time.
