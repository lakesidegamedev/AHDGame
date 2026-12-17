---
date: 2026-12-17
title: Loading label only on first boot
summary: Opening a new page while the app is already open keeps the thin top progress bar without showing the Loading word.
tags: [ui, navigation]
badges: [patch]
areas: [frontend]
---

The Loading label no longer appears on every in-app page change or inside the native client shells that draw their own load indicators. It stays on the initial app boot.
