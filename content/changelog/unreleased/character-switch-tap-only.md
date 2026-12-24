---
date: 2026-12-24
title: Characters only switch when you tap
summary: Switching characters in the top bar and the phone dock now happens from a button you tap, so a page can no longer change your character on its own.
tags: [mobile, navigation, characters]
badges: [patch]
areas: [frontend, backend]
---

## What changed

- Character rows for your other characters in the top bar and the phone dock are buttons now. Tapping one switches your active character, and nothing switches it for you.
- The old switch-by-link address no longer switches anything, so a link opened in the background or preloaded by the browser cannot change your character.
- The phone app receives the switch action as a POST request instead of a link.
