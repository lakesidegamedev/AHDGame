---
date: 2026-12-28
title: Owners of a single-owner private company set their own CEO salary
summary: >-
  A corporation that is 100% privately held by one owner shows no Board tab, so
  there was no board chair who could approve its CEO salary. Its CEO can now set
  the salary directly in the CEO Office budget panel.
tags: [corporations, governance, ui]
badges: [patch]
areas: [fullstack]
---

A corporation that is 100% privately held by one owner shows no Board tab,
because there are no outside shareholders to elect directors. That hid the only
place where CEO pay can be approved, leaving the owner-CEO with no way to change
it. On these corporations the CEO Office budget panel now has an editable CEO
salary row with a Save salary button, using the same 1.25x revenue cap the
board-chair route enforces. Public corporations and corporations with more than
one shareholder keep the board chair route as before.
