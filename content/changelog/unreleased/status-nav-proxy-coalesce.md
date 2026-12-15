---
date: 2026-12-15
title: Lighter status and navigation requests
summary: The minimal status bar and navigation load less character data, and the notification inbox rejects invalid pagination.
tags: [status bar, navigation, notifications]
badges: [patch]
areas: [backend]
---

## Developer notes

- Read only the character fields needed for minimal status polling.
- Reuse owned character IDs for Campaign Manager access and the charter badge.
- Share concurrent reads of public viewing and maintenance settings while keeping invalidation safe.
