---
date: 2026-12-10
title: Bound guarded history retention work
summary: >-
  The archive job checks corporation and portfolio history guards once when
  selecting candidates. After each upload it rechecks the affected identities
  before deleting the archived rows.
tags: [operations, database]
badges: [patch]
areas: [backend]
---

## What changed

- Limit each pass to 60,000 corporation history rows and 10,000 portfolio history rows. Select candidates after protecting the latest corporation rows and earliest portfolio rows, including ties and singletons.
- Keep rows with missing or malformed guard fields. Stop guarded deletions when a turn starts, advances, or the world changes before deletion.
