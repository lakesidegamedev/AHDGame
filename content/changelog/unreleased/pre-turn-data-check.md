---
date: 2026-12-30
title: The turn checks its data before it starts
summary: A pre-turn data check reads the live records the funded market and bond turn use and stops the turn, naming the record, before anything is written.
tags: [mechanics]
badges: [patch]
areas: [backend]
---

Before its first step a turn now checks the live records the funded producer market and bond turn process. It stops the turn with a plain message naming the record when a central bank holds money for a country this world does not have, when a budget, central bank, producer wallet or corporation uses a currency with no observed exchange rate, when a previous funded turn was left frozen and unsettled or fell past the catch-up limit, or when a producer wallet or corporation has invalid cash. It also logs warnings for harmless orphan banks, corporations whose country is missing from the world, and unusually large waves of maturing bonds. The check runs before any step writes anything, so once the record is repaired the next attempt starts clean.
