---
date: 2026-12-07
title: Cabinet members can resign, and only the President can fire them
summary: >-
  A seated cabinet member now has a Resign action on the administration table.
  Removing a member stays with the President alone.
tags: [cabinet, politics, executive]
badges: [minor]
areas: [backend, frontend]
---

## What changed

- A seated cabinet member sees a Resign action on their own row in the cabinet
  and White House administration tables. Resigning leaves the seat vacant until
  the President fills it.
- Nobody can resign another member's seat. The server checks that the caller
  owns the seated character, and refuses NPP-held seats that have no player.
- Firing remains the President's alone. The Fire action is unchanged and still
  appears only to the sitting President.
