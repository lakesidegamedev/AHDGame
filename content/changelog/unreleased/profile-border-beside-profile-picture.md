---
date: 2026-12-18
title: Profile border picker sits beside your profile picture
summary: >-
  Choose, change, or remove your portrait border in Game settings under Public
  profile media, next to the profile picture upload. The supporter settings
  section now points there.
tags: [settings, cosmetics]
badges: [patch]
areas: [frontend]
---

## Developer notes

- New `ProfileBorderPicker` client component renders the border options with the same
  `PATREON_BORDER_OPTIONS` rules and PATCHes `/api/settings/patreon` with a border-only patch.
- The Game bucket's Public profile media card (settings page view) mounts the picker under the
  portrait and header uploads; the settings search matches "border" for that bucket.
- The supporter section in Account keeps a link card to the new location instead of the picker.
