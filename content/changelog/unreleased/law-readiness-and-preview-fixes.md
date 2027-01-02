---
date: 2027-01-02
title: Law readiness effects, trade-off previews and diplomacy wording fixed
summary: >-
  Armed-forces readiness laws now apply during turns, bill trade-off previews
  show the right arrow direction, diplomacy no longer claims to move trade
  balance, and the Policy Effects wiki matches both law systems.
tags: [legislation, ui, military]
badges: [patch]
areas: [backend, frontend]
---

- **Armed-forces readiness laws (L48):** the turn engine now loads each country's law levers with its defense budget, so readiness law changes apply during turns instead of only appearing on the conflict record.
- **Trade-off arrows on bills:** bill comparisons now account for negative target weights, so raising a law that lowers a secondary metric shows a red downward arrow instead of a green upward arrow.
- **Diplomacy and foreign aid (L54):** removed the contradictory Trade balance effect from the law picker so it matches its spending-only role.
- **Gameplay driver scaling:** aligned gameplay-driven pressure scaling with the 30-point policy pressure scale.
- **Policy Effects wiki:** updated to cover both five-choice reviewed laws (US, CA, IE, independent SCO/WAL) and level 0 to 4 law books (UK, JP, DE, RU, DD, CN), including direct game-rule levers, diminishing returns, and full department capacity in the UK and Japan.
