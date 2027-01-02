---
date: 2026-12-31
title: Economy changes can be proven before they ship
summary: A new developer tool tests a balance change on the live economy and on a fresh world before release.
tags: [economy]
badges: [patch]
areas: [backend]
---

Developers can now test an economy change against a copy of the live market and a newly started world in one run. The tool replays a few real turns with the old and new rules, measures how much the market varies by itself, and reports whether the change did what it claims. The same tool scans the whole game for broken figures, tests single rules from politics and war as well as the economy, and projects prices with capacity under construction counted. It also keeps score of its own forecasts against the guess that nothing changes, and hides the ones that do no better. It can look up to two weeks ahead for the figures where that has worked before, such as GDP and household cash. It can also call every open election, before or during voting, with the chance of winning each race and holding each chamber, using the game's own voting rules on what voters think now. It learns how votes move from the previous game world as well as this one, and says where a forecast failed there. Finished world simulations can be loaded too, and are marked against what the real world then did. It can also forecast what a change would do before anybody has played it, and checks those forecasts once the change is played in full. Nothing changes for players.
