---
date: 2026-12-30
title: An empty central bank record no longer stops the turn
summary: A central bank record for a country that is not in the world could stop the whole turn. The turn now carries on.
tags: [mechanics]
badges: [patch]
areas: [backend]
---

The turn looked up a currency for every central bank, even an empty one belonging to a country with no budget or currency in this world. Finding none, it stopped the game. Empty records are now passed over. The turn still stops if a central bank holds money that cannot be valued.
