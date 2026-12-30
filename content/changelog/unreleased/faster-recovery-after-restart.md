---
date: 2026-12-29
title: Turns recover faster after a server restart
summary: >-
  A restart in the middle of an hour no longer holds up the next turn for up to 20 minutes.
tags: [turns]
badges: [patch]
areas: [backend]
---

If the server restarted while the game was doing its updates between turns, the next turn could start up to 20 minutes late. The game now notices within about three minutes and carries on.
