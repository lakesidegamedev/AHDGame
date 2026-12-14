---
date: 2026-12-14
title: NPP companies labelled as player run after a caretaker install
summary: >-
  A company with no human owner is listed as NPP run again, including ones given a caretaker after their CEO seat emptied.
tags: [corporations, npp]
badges: [patch]
areas: [backend]
---

## What changed

- An ownerless company no longer records a caretaker for a player who does not exist, so the group page and the systems behind it read it as NPP run.
- Companies already carrying that stray caretaker record are cleared.
