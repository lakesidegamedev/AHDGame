---
date: 2026-12-12
title: Primary screens open on the reader's own campaign party
tags: [elections, ui]
badges: [patch]
areas: [fullstack]
---

## What changed

- Both primary screens - the election page's primary phase (map, party tabs and state carve-up) and the Blend board - now pick their opening party from the campaign the reader is on: candidate, campaign manager or running mate.
- They previously looked only for a candidate row flagged `isYou`. A campaign manager has no filing of their own, so nothing matched, the first party in the payload won, and a Democratic manager opened the Republican primary - Republican map legend, the rival leading Florida, and the campaign desk below showing their own candidate.
- The shared rule lives in `src/lib/elections/defaultPrimaryParty.ts`: the managed campaign, then the reader's own candidacy, then the reader's party, then the first party so the board is never blank.
