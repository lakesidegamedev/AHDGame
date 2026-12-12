---
date: 2026-12-11
title: Primary board opens on the reader's own campaign party
tags: [elections, ui]
badges: [patch]
areas: [fullstack]
---

## What changed

- The Blend primary screen now picks its opening party from the campaign the reader is on (candidate, manager or running mate), then their own candidacy, then their own party.
- Previously it only looked for a candidate row flagged `isYou`, so a campaign manager with no filing of their own fell through to the first party in the payload and opened the rival party's board, complete with that party's filers.
- The first party remains the last fallback so the board is never blank.
