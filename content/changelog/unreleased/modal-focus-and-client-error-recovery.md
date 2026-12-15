---
date: 2026-12-15
title: Keyboard focus and retry controls
summary: Dialogs keep keyboard focus inside while open, and Congress, Market, and the singleplayer guide show when an action needs a retry.
tags: [accessibility, congress, market, singleplayer]
badges: [patch]
areas: [frontend]
---

## What changed

- Closing a dialog returns keyboard focus to the control that opened it when that control is still available.
- Congress leadership and Market previews show when data fails to load and offer a retry. Exchange comparison keeps the totals it has loaded.
- The singleplayer turn timer works when browser storage is blocked, and failed guide actions can be retried.
