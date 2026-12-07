---
date: 2026-12-01
title: State party strength for regional bills
summary: >-
  State party chairs now use their party's Political Strength when asking a
  party legislator to introduce a regional bill.
# Free text. What the change was about: economy, elections, balance, corporations.
tags: [parties, legislature]
# How big this change is, which sets how it is grouped in the release post.
# One of: major | minor | patch | hotfix
badges: [patch]
# Which part of the codebase moved. Any of: backend | frontend | fullstack | engine
areas: [fullstack]
---

## What changed

- The state party pays 4 to 8 Political Strength according to recent party
  actions. National influence costs remain in place. If a bill with provisions
  is enacted, the Political Strength is returned to the state party up to its
  current cap.
