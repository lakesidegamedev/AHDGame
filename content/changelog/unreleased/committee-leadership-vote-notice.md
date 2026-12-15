---
date: 2026-12-15
title: New committee members are told when they can vote on party leadership
summary: >-
  When a party that elects its national leadership by committee seats a new
  committee member during an open leadership election, that member now gets a
  notification that they can vote in the race.
tags: [parties, elections, notifications]
badges: [minor]
areas: [backend]
---

## Developer notes

- Committee election resolution now looks up active `nationalPartyElections` (status
  `voting`, window not yet closed) for parties with
  `leadershipElectionMethod === "committee"`.
- A newly seated winner (not on the previous committee) receives a
  `committee_leadership_vote_eligible` notification naming the open positions and
  linking to the party page. Returning members and non-committee parties receive
  nothing extra.
- The new notification type is registered in the notification type list, inbox
  category, delivery, priority, presentation label, source link, page alerts,
  singleplayer batch and English settings label.
