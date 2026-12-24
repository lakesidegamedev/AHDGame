---
date: 2026-12-24
title: Default Discord auto-role sync to the first profile with a settings override
summary: Multi-profile accounts now send a single deterministic character to Discord role sync—defaulting to the first (oldest) profile—and players with multiple profiles can pick a different profile in Settings → Identity.
tags: [profiles, discord, settings]
badges: [patch]
areas: [backend, frontend]
---

## What changed

- `GET` and `POST /api/discord-bot/sync-roles` now resolve exactly one character per linked Discord user instead of picking an arbitrary document or emitting duplicate entries for multi-profile accounts.
- By default, Discord auto-roles follow the user's first (oldest) active character.
- Added `GET`/`PATCH /api/settings/discord-role-character` and a **Discord role sync profile** selector in Settings → Identity (shown when Discord is linked and the account has more than one profile, or a custom preference is set).
